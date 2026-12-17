import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

import type { FetchLike } from "../src/library/libcal.js";
import { StudySpacesService, studySpacesInput, type StudySpacesProfile } from "../src/library/study-spaces.js";

const roomsHtml = fs.readFileSync(new URL("./fixtures/libcal-spaces-rooms.html", import.meta.url), "utf8");
const gridText = fs.readFileSync(new URL("./fixtures/libcal-grid.json", import.meta.url), "utf8");

function profile(baseUrl: string): StudySpacesProfile {
  return {
    baseUrl,
    locations: [
      { lid: 102, name: "North Library", groups: [{ gid: 2002, name: "Group rooms" }, { gid: 2003, name: "Seminar rooms" }, { gid: 2004, name: "Project rooms" }] },
      { lid: 103, name: "South Library", groups: [{ gid: 2005, name: "Group rooms" }, { gid: 2006, name: "Seminar rooms" }, { gid: 2007, name: "Project rooms" }] },
    ],
  } as StudySpacesProfile;
}

function fakeLibCal() {
  const grids: string[] = [];
  const fetchImpl: FetchLike = async (url, init = {}) => {
    if (init.method === "POST") {
      grids.push(String(init.body));
      return new Response(gridText, { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response(roomsHtml, { status: 200, headers: { "Content-Type": "text/html; charset=UTF-8" } });
  };
  return { grids, fetchImpl };
}

test("on a computer, location \"all\" checks every room group in one call, in order", async () => {
  const { grids, fetchImpl } = fakeLibCal();
  const service = new StudySpacesService(profile("https://all.example.edu"), { timeZone: "UTC", fetchImpl });
  const result = await service.run(studySpacesInput.parse({ location: "all", date: "2030-01-07" }));
  assert.equal(grids.length, 6);
  assert.deepEqual(result.results.map((r) => `${r.location} / ${r.space}`), [
    "North Library / Group rooms", "North Library / Seminar rooms", "North Library / Project rooms",
    "South Library / Group rooms", "South Library / Seminar rooms", "South Library / Project rooms",
  ]);
  assert.equal("skipped" in result, false);
});

test("the Worker's per-call cap checks the first groups and names the rest", async () => {
  const { grids, fetchImpl } = fakeLibCal();
  const service = new StudySpacesService(profile("https://capped.example.edu"), { timeZone: "UTC", fetchImpl, maxGroupsPerCall: 4, maxPages: 3 });
  const result = await service.run(studySpacesInput.parse({ location: "all", date: "2030-01-07" }));
  assert.equal(grids.length, 4);
  assert.equal(result.results.length, 4);
  assert.deepEqual("skipped" in result ? result.skipped : [], ["South Library / Seminar rooms", "South Library / Project rooms"]);
});
