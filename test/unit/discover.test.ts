import test from "node:test";
import assert from "node:assert/strict";
import {
  applyRerank,
  isValidPdfBytes,
  markAlreadyInLibrary,
  mergeAndDedupePapers,
  normalizeDoi,
  normalizeTitle,
  parseArxivAtomXml,
  reconstructOpenAlexAbstract,
  type DiscoveredPaper,
} from "../../src/core/discover";

test("normalizeDoi strips URL prefixes and lowercases", () => {
  assert.equal(normalizeDoi("https://doi.org/10.1000/XYZ"), "10.1000/xyz");
  assert.equal(normalizeDoi("doi: 10.1000/AbC "), "10.1000/abc");
});

test("normalizeTitle ignores punctuation and case", () => {
  assert.equal(
    normalizeTitle("Attention: Is All You Need!"),
    "attention is all you need",
  );
});

test("reconstructOpenAlexAbstract rebuilds word order from inverted index", () => {
  const text = reconstructOpenAlexAbstract({
    Hello: [0],
    world: [1],
    from: [2],
    OpenAlex: [3],
  });
  assert.equal(text, "Hello world from OpenAlex");
});

test("parseArxivAtomXml extracts entries, creators, year, and HTTPS PDF link", () => {
  const xml = `
    <feed>
      <entry>
        <id>http://arxiv.org/abs/1706.03762v5</id>
        <published>2017-06-12T17:57:34Z</published>
        <title>Attention Is All You Need</title>
        <summary>We propose the Transformer architecture.</summary>
        <author><name>Ashish Vaswani</name></author>
        <author><name>Noam Shazeer</name></author>
        <link title="pdf" href="http://arxiv.org/pdf/1706.03762v5" type="application/pdf"/>
        <arxiv:doi>10.48550/arXiv.1706.03762</arxiv:doi>
      </entry>
    </feed>
  `;
  const papers = parseArxivAtomXml(xml);
  assert.equal(papers.length, 1);
  assert.equal(papers[0].title, "Attention Is All You Need");
  assert.equal(papers[0].year, "2017");
  assert.deepEqual(papers[0].creators, ["Ashish Vaswani", "Noam Shazeer"]);
  assert.equal(papers[0].oaPdfUrl, "https://arxiv.org/pdf/1706.03762v5");
  assert.equal(papers[0].doi, "10.48550/arxiv.1706.03762");
  assert.equal(papers[0].itemType, "preprint");
});

test("mergeAndDedupePapers merges by DOI/title and preserves richest fields", () => {
  const a: DiscoveredPaper = {
    id: "crossref:1",
    source: "crossref",
    title: "Causal ML!",
    creators: ["A. Smith"],
    year: "2023",
    venue: "Nature",
    abstract: "",
    doi: "https://doi.org/10.1234/CAUSAL",
    url: "https://doi.org/10.1234/causal",
    oaPdfUrl: null,
    citationCount: 12,
    itemType: "journalArticle",
    inLibrary: false,
  };
  const b: DiscoveredPaper = {
    id: "openalex:1",
    source: "openalex",
    title: "Causal ML",
    creators: ["Alice Smith", "Bob Jones"],
    year: "2023",
    venue: "",
    abstract: "Detailed abstract.",
    doi: "10.1234/causal",
    url: "",
    oaPdfUrl: "https://example.org/causal.pdf",
    citationCount: 25,
    itemType: "journalArticle",
    inLibrary: false,
  };
  const merged = mergeAndDedupePapers([a, b]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].abstract, "Detailed abstract.");
  assert.equal(merged[0].oaPdfUrl, "https://example.org/causal.pdf");
  assert.equal(merged[0].citationCount, 25);
  assert.equal(merged[0].venue, "Nature");
  assert.equal(merged[0].creators.length, 2);
});

test("markAlreadyInLibrary flags DOI and title matches", () => {
  const papers: DiscoveredPaper[] = [
    {
      id: "1",
      source: "openalex",
      title: "Known Paper",
      creators: [],
      year: "2024",
      venue: "",
      abstract: "",
      doi: "10.1/known",
      url: "",
      oaPdfUrl: null,
      citationCount: null,
      itemType: "journalArticle",
      inLibrary: false,
    },
    {
      id: "2",
      source: "arxiv",
      title: "New Paper",
      creators: [],
      year: "2025",
      venue: "",
      abstract: "",
      doi: "",
      url: "",
      oaPdfUrl: null,
      citationCount: null,
      itemType: "preprint",
      inLibrary: false,
    },
  ];
  const marked = markAlreadyInLibrary(papers, {
    dois: new Map([["10.1/known", "KEY1"]]),
    titles: new Map(),
  });
  assert.equal(marked[0].inLibrary, true);
  assert.equal(marked[0].libraryItemKey, "KEY1");
  assert.equal(marked[1].inLibrary, false);
});

test("isValidPdfBytes checks %PDF- magic header", () => {
  assert.equal(
    isValidPdfBytes(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31])),
    true,
  );
  assert.equal(
    isValidPdfBytes(new TextEncoder().encode("<html>Paywall</html>")),
    false,
  );
});

test("applyRerank reorders known papers without inventing entries", () => {
  const base: DiscoveredPaper[] = [
    {
      id: "p1",
      source: "openalex",
      title: "First",
      creators: [],
      year: "",
      venue: "",
      abstract: "",
      doi: "",
      url: "",
      oaPdfUrl: null,
      citationCount: null,
      itemType: "journalArticle",
      inLibrary: false,
    },
    {
      id: "p2",
      source: "arxiv",
      title: "Second",
      creators: [],
      year: "",
      venue: "",
      abstract: "",
      doi: "",
      url: "",
      oaPdfUrl: null,
      citationCount: null,
      itemType: "preprint",
      inLibrary: false,
    },
  ];
  const reranked = applyRerank(base, [
    { id: "invented", reason: "Should be ignored" },
    { id: "p2", reason: "Directly answers question." },
  ]);
  assert.deepEqual(
    reranked.map((p) => p.id),
    ["p2", "p1"],
  );
  assert.equal(reranked[0].whyRelevant, "Directly answers question.");
});
