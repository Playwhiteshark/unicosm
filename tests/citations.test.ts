import assert from "node:assert/strict";
import { test } from "node:test";

import { citableFromPrimo, formatCitation } from "../src/library/citations.js";

// Synthetic Primo documents; the expected strings follow primo-mcp-server's citations.py.
const article = citableFromPrimo({
  pnx: {
    control: { recordid: ["cdi_example_article"] },
    display: { title: ["Sorting small arrays."], type: ["article"], creator: ["Example, Ada Byron; Sample, Alan"], identifier: ["ISSN: 1234-5678", "DOI: 10.1000/xyz123"] },
    addata: { jtitle: ["Journal of Examples"], volume: ["12"], issue: ["3"], spage: ["45"], epage: ["67"], date: ["2021-05-01"] },
  },
});

const book = citableFromPrimo({
  pnx: {
    control: { recordid: ["alma99"] },
    display: { title: ["A book about tests"], type: ["book"], creator: ["Writer, Grace"], publisher: ["Example Press"], creationdate: ["2019"] },
    addata: {},
  },
});

test("reads citation fields from a Primo document", () => {
  assert.equal(article.recordId, "cdi_example_article");
  assert.deepEqual(article.creators, ["Example, Ada Byron", "Sample, Alan"]);
  assert.equal(article.doi, "10.1000/xyz123");
  assert.equal(article.creationDate, "2021-05-01");
});

test("formats an article in every style", () => {
  assert.equal(formatCitation(article, "apa7"), "Example, A. B. & Sample, A. (2021). Sorting small arrays. *Journal of Examples*, *12*(3), 45-67. https://doi.org/10.1000/xyz123");
  assert.equal(formatCitation(article, "harvard"), "Example, A. B. & Sample, A. (2021) 'Sorting small arrays', *Journal of Examples*, vol. 12, no. 3, pp. 45-67. https://doi.org/10.1000/xyz123");
  assert.equal(formatCitation(article, "chicago"), "Example, A. B., and Sample, A.. \"Sorting small arrays.\" *Journal of Examples* 12, no. 3 (2021): 45-67. https://doi.org/10.1000/xyz123");
  assert.equal(formatCitation(article, "ieee"), "A. B. Example, and A. Sample, \"Sorting small arrays,\" *Journal of Examples*, vol. 12, no. 3, pp. 45-67, 2021. doi: 10.1000/xyz123.");
  assert.equal(formatCitation(article, "vancouver"), "Example AB, Sample A. Sorting small arrays. Journal of Examples. 2021;12(3):45-67. doi:10.1000/xyz123");
});

test("formats a book and falls back for missing authors", () => {
  assert.equal(formatCitation(book, "apa7"), "Writer, G. (2019). *A book about tests*. Example Press.");
  assert.equal(formatCitation(book, "chicago"), "Writer, G.. *A book about tests*. Example Press, 2019.");
  assert.equal(formatCitation({ ...book, creators: [], creationDate: "" }, "ieee"), "Unknown author, *A book about tests*. Example Press, n.d..");
});

test("catalogue dates in brackets and statements of responsibility are cleaned", () => {
  const record = { recordId: "x", title: "Deep learning / Ian Goodfellow, Yoshua Bengio and Aaron Courville.", resourceType: "book", creators: ["Goodfellow, Ian"], authorsStructured: [], publisher: "The MIT Press", creationDate: "[2016]", doi: "", journalTitle: "", volume: "", issue: "", startPage: "", endPage: "" };
  assert.equal(formatCitation(record, "harvard"), "Goodfellow, I. (2016) *Deep learning*, The MIT Press.");
});

test("structured authors (addata.au) win over display creators in every style", () => {
  const record = citableFromPrimo({
    pnx: {
      control: { recordid: ["cdi_structured"] },
      display: { title: ["Structured names"], type: ["article"], creator: ["Displayonly, Zed"], creationdate: ["2020"] },
      addata: { au: ["Structured, Ada", "Second, Bob"], jtitle: ["Journal of Examples"], date: ["1999"] },
    },
  });
  assert.deepEqual(record.authorsStructured, ["Structured, Ada", "Second, Bob"]);
  assert.deepEqual(record.creators, ["Displayonly, Zed"]);
  assert.equal(record.creationDate, "2020", "the display date wins over addata.date");
  const expected: Record<string, string> = {
    apa7: "Structured, A. & Second, B. (2020). Structured names. *Journal of Examples*.",
    harvard: "Structured, A. & Second, B. (2020) 'Structured names', *Journal of Examples*.",
    chicago: "Structured, A., and Second, B.. \"Structured names.\" *Journal of Examples* (2020).",
    ieee: "A. Structured, and B. Second, \"Structured names,\" *Journal of Examples*, 2020.",
    vancouver: "Structured A, Second B. Structured names. Journal of Examples. 2020.",
  };
  for (const [style, text] of Object.entries(expected)) {
    const formatted = formatCitation(record, style as "apa7");
    assert.equal(formatted, text, style);
    assert.doesNotMatch(formatted, /Displayonly/, style);
  }
  // Without structured authors the display creators are used.
  assert.equal(formatCitation({ ...record, authorsStructured: [] }, "apa7"), "Displayonly, Z. (2020). Structured names. *Journal of Examples*.");
});

test("a single structured author given as a string, a lowercase DOI and a review count as article fields", () => {
  const record = citableFromPrimo({
    pnx: {
      control: { recordid: "cdi_single" },
      display: { title: "Reviewing things", type: ["Review"], identifier: ["doi: 10.1000/abc"] },
      addata: { au: "Solo, Han", jtitle: ["Review Quarterly"], volume: ["4"], spage: ["9"], date: ["2018"] },
    },
  });
  assert.equal(record.recordId, "cdi_single");
  assert.deepEqual(record.authorsStructured, ["Solo, Han"]);
  assert.equal(record.doi, "10.1000/abc");
  assert.equal(record.creationDate, "2018", "addata.date is the fallback");
  assert.equal(formatCitation(record, "apa7"), "Solo, H. (2018). Reviewing things. *Review Quarterly*, *4*, 9. https://doi.org/10.1000/abc");
  assert.equal(formatCitation(record, "bogus" as "apa7"), formatCitation(record, "apa7"), "an unknown style falls back to APA 7");
});
