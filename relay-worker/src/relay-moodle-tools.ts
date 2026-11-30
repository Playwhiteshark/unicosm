import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

import {
  LOCAL_CACHE_WRITE,
  PROVIDER_READ_ONLY,
  registerForwardedTool,
  type DeviceForwarder,
} from "./relay-tools.js";

export function registerMoodleRelayTools(server: McpServer, forward: DeviceForwarder): void {
  registerForwardedTool(server, forward, {
    name: "moodle_status",
    title: "UCL Moodle status",
    description: "Check the active read-only Moodle transport and authenticated site status.",
    inputSchema: z.object({}),
    annotations: PROVIDER_READ_ONLY,
  });
  registerForwardedTool(server, forward, {
    name: "moodle_courses",
    title: "List UCL Moodle courses",
    description: "List the authenticated student's enrolled Moodle courses.",
    inputSchema: z.object({}),
    annotations: PROVIDER_READ_ONLY,
  });
  registerForwardedTool(server, forward, {
    name: "moodle_course_outline",
    title: "Read Moodle course outline",
    description: "Read sections and activities for one enrolled Moodle course.",
    inputSchema: z.object({ courseId: z.number().int().positive() }),
    annotations: PROVIDER_READ_ONLY,
  });
  registerForwardedTool(server, forward, {
    name: "moodle_course_grades",
    title: "Read my Moodle grades for a course",
    description: "Read the signed-in student's own Moodle user grade report for one enrolled course (from moodle_courses): grade items with their categories, weights, grades, ranges, percentages, contribution to the course total, released feedback, and category/course totals. It also lists visible graded-type activities that have no row in the report (coverage.missingFromReport), because teachers often hide items from the gradebook; for quizzes, follow up with moodle_quiz_results. Call once per course to compare several modules. Read-only; nothing is stored.",
    inputSchema: z.object({ courseId: z.number().int().positive() }),
    annotations: PROVIDER_READ_ONLY,
  });
  registerForwardedTool(server, forward, {
    name: "moodle_quiz_results",
    title: "Read my Moodle quiz results",
    description: "Read the signed-in student's own results from the quiz pages of one enrolled course: the quiz grade Moodle shows (e.g. \"Your final grade for this quiz is 13.50/15.00\"), grading method, each attempt's state, marks, grade and released feedback. Use it when moodle_course_grades lists quizzes as missing from the report. Pass quizIds (module IDs from moodle_course_outline or the grades coverage) to read specific quizzes; otherwise up to 10 visible quizzes are read. Never starts or reviews an attempt. \"not-released\" is not a zero. Read-only; nothing is stored.",
    inputSchema: z.object({
      courseId: z.number().int().positive(),
      quizIds: z.array(z.number().int().positive()).min(1).max(10).optional(),
    }),
    annotations: PROVIDER_READ_ONLY,
  });
  registerForwardedTool(server, forward, {
    name: "moodle_resources",
    title: "List Moodle resources",
    description: "List files and activity links for a course, grouped by section. Downloadable files use opaque, short-lived file IDs rather than authenticated Moodle URLs.",
    inputSchema: z.object({ courseId: z.number().int().positive() }),
    annotations: PROVIDER_READ_ONLY,
  });
  registerForwardedTool(server, forward, {
    name: "moodle_read_resource",
    title: "Read selected Moodle document",
    description: "Fetch one explicitly selected Moodle resource and extract model-friendly text or Markdown. Successful reads may enter the disposable local document cache.",
    inputSchema: z.object({
      fileId: z.string().min(1),
      format: z.enum(["markdown", "text"]).default("markdown"),
    }),
    annotations: LOCAL_CACHE_WRITE,
  });
  registerForwardedTool(server, forward, {
    name: "moodle_recordings",
    title: "List Moodle lecture recordings",
    description: "List the Panopto lecture recordings for one enrolled course (title, date, duration). Use moodle_recording_transcript to read what was said in one.",
    inputSchema: z.object({ courseId: z.number().int().positive() }),
    annotations: PROVIDER_READ_ONLY,
  });
  registerForwardedTool(server, forward, {
    name: "moodle_recording_transcript",
    title: "Read a lecture recording transcript",
    description: "Read the timestamped captions (automatic transcript) of one lecture recording returned by moodle_recordings. Successful reads may enter the disposable document cache for document_search.",
    inputSchema: z.object({
      courseId: z.number().int().positive(),
      recordingId: z.string().min(36).max(36),
      maxChars: z.number().int().min(1_000).max(400_000).default(150_000),
    }),
    annotations: LOCAL_CACHE_WRITE,
  });
}
