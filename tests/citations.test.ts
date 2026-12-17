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
