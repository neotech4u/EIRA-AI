export function DiscoverTab() {
  return (
    <div className="zrcopilot-placeholder">
      <div className="zrcopilot-placeholder-mark" aria-hidden="true">
        ⌕
      </div>
      <h2>Discover literature</h2>
      <p>
        Search real scholarly databases from the side panel. AI helps turn your
        question into good queries and explains why a result is relevant; it
        never invents the papers themselves.
      </p>
      <ul className="zrcopilot-plan-list">
        <li>
          <strong>Sources:</strong> OpenAlex, Crossref, and arXiv, with Unpaywall
          for legal open-access PDF links.
        </li>
        <li>
          <strong>Import:</strong> adds real metadata to Zotero and attaches a PDF
          only when an open-access copy exists.
        </li>
        <li>
          <strong>No duplicates:</strong> checks DOI and title against your
          library before importing.
        </li>
      </ul>
      <div className="zrcopilot-coming-soon">
        Planned for milestone M3 — not active in this foundation build.
      </div>
    </div>
  );
}
