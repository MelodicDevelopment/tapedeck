import { css, type TemplateResult } from '@melodicdev/core'

export const youtubeExportStyles = (): TemplateResult => css`
  :host {
    display: contents;
  }

  .youtube-export {
    max-height: min(86vh, 640px);
    overflow-y: auto;
  }

  .export-copy {
    margin: 0;
    color: var(--td-muted);
    font-size: 13.5px;
    line-height: 1.5;
    text-align: left;
  }

  .export-privacy {
    display: flex;
    min-width: 0;
    flex-direction: column;
    gap: 2px;
    margin: 0;
    padding: 0;
    border: 0;
  }

  .export-privacy legend {
    margin-bottom: 6px;
    padding: 0;
    color: var(--td-faint);
    font-size: 10.5px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }

  .export-privacy__option {
    display: flex;
    align-items: center;
    gap: 11px;
    padding: 8px 10px;
    border-radius: 10px;
    cursor: pointer;
    text-align: left;
  }

  .export-privacy__option:hover {
    background: var(--td-raised);
  }

  .export-privacy__option input {
    width: 15px;
    height: 15px;
    flex: 0 0 auto;
    margin: 0;
    accent-color: var(--td-accent);
  }

  .export-privacy__option > span {
    display: flex;
    min-width: 0;
    flex-direction: column;
    gap: 2px;
  }

  .export-privacy__option strong {
    font-size: 13px;
    font-weight: 600;
  }

  .export-privacy__option span span {
    color: var(--td-muted);
    font-size: 11.5px;
  }

  .export-note {
    display: flex;
    align-items: flex-start;
    gap: 9px;
    margin: 0;
    padding: 10px 12px;
    border-radius: 10px;
    color: var(--td-muted);
    background: var(--td-well);
    font-size: 12px;
    line-height: 1.5;
    text-align: left;
  }

  .export-note svg {
    width: 15px;
    height: 15px;
    flex: 0 0 auto;
    margin-top: 1px;
  }

  .export-note--error {
    color: var(--td-warn);
    background: var(--td-warn-dim);
  }

  .export-status {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    padding: 14px 0 6px;
    text-align: center;
  }

  .export-status > svg {
    width: 26px;
    height: 26px;
    color: var(--td-accent-soft);
  }

  .export-status--done > svg {
    color: var(--td-success);
  }

  .export-status strong {
    font-size: 15px;
    font-weight: 650;
  }

  .export-status p {
    margin: 0;
    color: var(--td-muted);
    font-size: 13px;
    line-height: 1.5;
  }

  .export-progress {
    width: 100%;
    height: 6px;
    margin-top: 6px;
    overflow: hidden;
    border: 0;
    border-radius: 3px;
    background: var(--td-well);
    accent-color: var(--td-accent);
    appearance: none;
  }

  .export-progress::-webkit-progress-bar {
    background: var(--td-well);
  }

  .export-progress::-webkit-progress-value {
    border-radius: 3px;
    background: var(--td-accent);
    transition: width 200ms ease;
  }

  .export-progress::-moz-progress-bar {
    background: var(--td-accent);
  }

  .export-link {
    display: flex;
    gap: 8px;
  }

  .export-link__field {
    min-width: 0;
    height: 40px;
    flex: 1;
    font-size: 12.5px;
  }

  .export-link .button {
    flex: 0 0 auto;
    gap: 6px;
    padding: 0 14px;
    font-size: 13px;
  }

  .export-link .button svg,
  .export-actions .button svg {
    width: 15px;
    height: 15px;
  }

  .export-actions {
    display: flex;
    gap: 10px;
  }

  .export-actions .button {
    height: 42px;
    min-height: 42px;
    flex: 1;
    gap: 7px;
    padding: 0 16px;
    font-size: 13px;
  }
`
