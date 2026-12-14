//! Saves a mixtape to the user's YouTube account as a real playlist, through
//! the YouTube Data API. The only place Tapedeck writes to YouTube, and only
//! on an explicit request, with a permission asked for at that moment.

use std::time::Duration;

use reqwest::StatusCode;
use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, State};

use crate::auth::{self, transport_detail, AppState, CommandError};

const PLAYLISTS_ENDPOINT: &str = "https://www.googleapis.com/youtube/v3/playlists";
const PLAYLIST_ITEMS_ENDPOINT: &str = "https://www.googleapis.com/youtube/v3/playlistItems";
const EXPORT_PROGRESS_EVENT: &str = "tapedeck://youtube-export-progress";
/// YouTube's own limit on a playlist title.
const MAX_TITLE_CHARS: usize = 150;
/// Tries per video when YouTube answers with a passing failure.
const ITEM_ATTEMPTS: u32 = 3;

#[derive(Serialize, Clone)]
struct ExportProgress {
    /// Videos dealt with so far (added or skipped).
    done: usize,
    total: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    playlist_id: String,
    url: String,
    added: usize,
    /// Videos YouTube would not add (removed, private, or blocked).
    skipped: Vec<String>,
    /// Set when the export stopped early; says why, for the user. The
    /// playlist exists and holds whatever was added before the stop.
    incomplete: Option<String>,
}

/// A failed YouTube API call, reduced to what the callers branch on.
#[derive(Debug)]
struct ApiFailure {
    status: Option<StatusCode>,
    reason: String,
    message: String,
}

impl ApiFailure {
    fn is_quota(&self) -> bool {
        matches!(self.reason.as_str(), "quotaExceeded" | "dailyLimitExceeded")
    }

    fn is_missing_permission(&self) -> bool {
        matches!(
            self.reason.as_str(),
            "insufficientPermissions" | "ACCESS_TOKEN_SCOPE_INSUFFICIENT"
        )
    }

    /// Worth another try: the request never arrived, YouTube was busy, or it
    /// asked us to slow down.
    fn is_passing(&self) -> bool {
        match self.status {
            None => true,
            Some(status) => {
                status.is_server_error()
                    || status == StatusCode::CONFLICT
                    || status == StatusCode::TOO_MANY_REQUESTS
                    || matches!(
                        self.reason.as_str(),
                        "rateLimitExceeded" | "userRateLimitExceeded"
                    )
            }
        }
    }
}

fn parse_failure(status: StatusCode, body: &Value) -> ApiFailure {
    let text = |pointer: &str| {
        body.pointer(pointer)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned()
    };
    ApiFailure {
        status: Some(status),
        reason: text("/error/errors/0/reason"),
        message: text("/error/message"),
    }
}

/// One POST to the Data API. Not retried here: a create that timed out may
/// still have happened, and repeating it would duplicate it.
async fn post(
    state: &AppState,
    token: &str,
    endpoint: &str,
    part: &str,
    body: &Value,
) -> Result<Value, ApiFailure> {
    let response = state
        .client
        .post(endpoint)
        .query(&[("part", part)])
        .bearer_auth(token)
        .json(body)
        .send()
        .await
        .map_err(|error| ApiFailure {
            status: None,
            reason: String::new(),
            message: transport_detail(&error),
        })?;
    let status = response.status();
    let body = response.json::<Value>().await.unwrap_or(Value::Null);
    if status.is_success() {
        Ok(body)
    } else {
        Err(parse_failure(status, &body))
    }
}

/// Why the playlist itself could not be created, in the user's terms.
fn create_error(failure: ApiFailure) -> CommandError {
    if failure.status.is_none() {
        return CommandError::new(
            "YOUTUBE_UNREACHABLE",
            format!(
                "YouTube could not be reached ({}). Check your connection and try again.",
                failure.message
            ),
        );
    }
    if failure.is_quota() {
        return CommandError::new(
            "QUOTA_EXCEEDED",
            "Tapedeck has used up its YouTube allowance for today. Try again tomorrow.",
        );
    }
    if failure.is_missing_permission() || failure.status == Some(StatusCode::UNAUTHORIZED) {
        return CommandError::new(
            "YOUTUBE_ACCESS_REQUIRED",
            "Tapedeck needs your permission to create playlists on your YouTube account.",
        );
    }
    if failure.reason == "youtubeSignupRequired" {
        return CommandError::new(
            "YOUTUBE_CHANNEL_REQUIRED",
            "This Google account has no YouTube channel yet. Create one on youtube.com, then try again.",
        );
    }
    if failure.reason == "accessNotConfigured" {
        return CommandError::new(
            "YOUTUBE_API_DISABLED",
            "Saving to YouTube isn't switched on for this build of Tapedeck yet.",
        );
    }
    let detail = if failure.message.is_empty() {
        "no reason given".to_owned()
    } else {
        failure.message
    };
    CommandError::new(
        "YOUTUBE_REJECTED",
        format!("YouTube would not create the playlist ({detail})."),
    )
}

/// A playlist title YouTube accepts: no angle brackets, at most 150 characters.
fn playlist_title(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .filter(|character| !matches!(character, '<' | '>'))
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return "Tapedeck mixtape".to_owned();
    }
    trimmed.chars().take(MAX_TITLE_CHARS).collect()
}

fn is_video_id(value: &str) -> bool {
    value.len() == 11
        && value
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_'))
}

/// The ids worth sending: well-formed, each once, in mixtape order.
fn exportable_ids(video_ids: Vec<String>) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    video_ids
        .into_iter()
        .filter(|id| is_video_id(id) && seen.insert(id.clone()))
        .collect()
}

fn incomplete_note(added: usize, total: usize, why: &str) -> String {
    format!("{why} {added} of {total} videos were added before that.")
}

/// Creates a playlist on the signed-in user's YouTube account and fills it
/// with `video_ids`, in order. Videos YouTube refuses are skipped; running
/// out of quota or losing the connection stops early and says so in the
/// result rather than failing, because the playlist already exists by then.
#[tauri::command]
pub async fn create_youtube_playlist(
    app: AppHandle,
    state: State<'_, AppState>,
    title: String,
    video_ids: Vec<String>,
    privacy: String,
) -> Result<ExportResult, CommandError> {
    if !matches!(privacy.as_str(), "private" | "unlisted" | "public") {
        return Err(CommandError::new(
            "INVALID_PRIVACY",
            "Choose private, unlisted, or public for the playlist.",
        ));
    }
    let ids = exportable_ids(video_ids);
    if ids.is_empty() {
        return Err(CommandError::new(
            "NOTHING_TO_EXPORT",
            "This mixtape has no videos that can be saved to YouTube.",
        ));
    }

    let mut token = auth::youtube_access_token(&state).await?;
    let created = post(
        &state,
        &token,
        PLAYLISTS_ENDPOINT,
        "snippet,status",
        &json!({
            "snippet": { "title": playlist_title(&title) },
            "status": { "privacyStatus": privacy },
        }),
    )
    .await
    .map_err(create_error)?;
    let playlist_id = created
        .get("id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .ok_or_else(|| {
            CommandError::new(
                "YOUTUBE_RESPONSE_ERROR",
                "YouTube created the playlist but did not say where it is. Look for it under your playlists on YouTube.",
            )
        })?
        .to_owned();

    let total = ids.len();
    let mut added = 0;
    let mut skipped = Vec::new();
    let mut incomplete = None;

    // One at a time and in order: YouTube rejects concurrent inserts into the
    // same playlist, and the order of the calls is the order of the playlist.
    'videos: for (index, video_id) in ids.iter().enumerate() {
        let body = json!({
            "snippet": {
                "playlistId": playlist_id,
                "resourceId": { "kind": "youtube#video", "videoId": video_id },
            },
        });
        let mut attempt = 1;
        let mut renewed = false;
        loop {
            match post(&state, &token, PLAYLIST_ITEMS_ENDPOINT, "snippet", &body).await {
                Ok(_) => {
                    added += 1;
                    break;
                }
                // A long export can outlive the hour an access token lasts:
                // renew it once and try this video again.
                Err(failure) if failure.status == Some(StatusCode::UNAUTHORIZED) && !renewed => {
                    renewed = true;
                    match auth::youtube_access_token(&state).await {
                        Ok(fresh) => token = fresh,
                        Err(_) => {
                            incomplete = Some(incomplete_note(
                                added,
                                total,
                                "Tapedeck lost its permission to edit your YouTube playlists.",
                            ));
                            break 'videos;
                        }
                    }
                }
                Err(failure) if failure.is_quota() => {
                    incomplete = Some(incomplete_note(
                        added,
                        total,
                        "Tapedeck used up its YouTube allowance for today.",
                    ));
                    break 'videos;
                }
                Err(failure)
                    if failure.is_missing_permission()
                        || failure.status == Some(StatusCode::UNAUTHORIZED) =>
                {
                    incomplete = Some(incomplete_note(
                        added,
                        total,
                        "Tapedeck lost its permission to edit your YouTube playlists.",
                    ));
                    break 'videos;
                }
                Err(failure) if failure.is_passing() => {
                    if attempt >= ITEM_ATTEMPTS {
                        incomplete = Some(incomplete_note(
                            added,
                            total,
                            "YouTube stopped responding partway through.",
                        ));
                        break 'videos;
                    }
                    tokio::time::sleep(Duration::from_millis(800 * u64::from(attempt))).await;
                    attempt += 1;
                }
                // Anything else is about this one video (removed, private,
                // not allowed in playlists): leave it out and carry on.
                Err(_) => {
                    skipped.push(video_id.clone());
                    break;
                }
            }
        }
        let _ = app.emit(
            EXPORT_PROGRESS_EVENT,
            ExportProgress {
                done: index + 1,
                total,
            },
        );
    }

    Ok(ExportResult {
        url: format!("https://www.youtube.com/playlist?list={playlist_id}"),
        playlist_id,
        added,
        skipped,
        incomplete,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn titles_fit_youtubes_rules() {
        assert_eq!(playlist_title("  Road <trip>  "), "Road trip");
        assert_eq!(playlist_title(" <> "), "Tapedeck mixtape");
        assert_eq!(playlist_title(&"a".repeat(400)).chars().count(), 150);
    }

    #[test]
    fn only_well_formed_ids_are_sent_once_each() {
        let ids = exportable_ids(
            [
                "dQw4w9WgXcQ",
                "private-video",
                "9bZkp7q19f0",
                "dQw4w9WgXcQ",
                "",
            ]
            .map(str::to_owned)
            .to_vec(),
        );
        assert_eq!(ids, vec!["dQw4w9WgXcQ", "9bZkp7q19f0"]);
    }

    #[test]
    fn failures_are_sorted_into_stop_retry_or_skip() {
        let quota = parse_failure(
            StatusCode::FORBIDDEN,
            &json!({ "error": { "message": "Quota", "errors": [{ "reason": "quotaExceeded" }] } }),
        );
        assert!(quota.is_quota());
        assert!(!quota.is_passing());

        let busy = parse_failure(
            StatusCode::CONFLICT,
            &json!({ "error": { "errors": [{ "reason": "SERVICE_UNAVAILABLE" }] } }),
        );
        assert!(busy.is_passing());

        let missing = parse_failure(
            StatusCode::NOT_FOUND,
            &json!({ "error": { "errors": [{ "reason": "videoNotFound" }] } }),
        );
        assert!(!missing.is_quota() && !missing.is_passing() && !missing.is_missing_permission());

        let scope = parse_failure(
            StatusCode::FORBIDDEN,
            &json!({ "error": { "errors": [{ "reason": "insufficientPermissions" }] } }),
        );
        assert!(scope.is_missing_permission());
        assert_eq!(create_error(scope).code, "YOUTUBE_ACCESS_REQUIRED");
    }
}
