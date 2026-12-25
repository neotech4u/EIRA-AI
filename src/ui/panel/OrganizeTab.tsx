export function OrganizeTab() {
  return (
    <div className="zrcopilot-placeholder">
      <div className="zrcopilot-placeholder-mark" aria-hidden="true">
        ▤
      </div>
      <h2>Organize your library</h2>
      <p>
        When a paper with a PDF is added, the Organize queue will propose one of
        your existing folders and 2–3 reusable tags. You review each suggestion
        before anything changes.
      </p>
      <ul className="zrcopilot-plan-list">
        <li>
          <strong>Folders:</strong> uses your Zotero collections. A new folder is
          only created when you approve it.
        </li>
        <li>
          <strong>Tags:</strong> reuses your existing vocabulary, with no generic
          or near-duplicate tags.
        </li>
        <li>
          <strong>Control:</strong> Accept, Change, Dismiss, and Undo. Automatic
          filing is opt-in and never deletes anything.
        </li>
      </ul>
      <div className="zrcopilot-coming-soon">
        Planned for milestone M2 — not active in this foundation build.
      </div>
    </div>
  );
}
