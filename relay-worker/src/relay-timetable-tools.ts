import { McpServer } from "@modelcontextprotocol/server";

import {
  TIMETABLE_EVENTS_DESCRIPTION,
  TIMETABLE_NEXT_DESCRIPTION,
  timetableEventsInput,
  timetableNextInput,
} from "../../src/timetable/service.js";
import { STUDY_SPACES_DESCRIPTION, studySpacesInput } from "../../src/library/study-spaces.js";
import { PROVIDER_READ_ONLY, registerForwardedTool, type DeviceForwarder } from "./relay-tools.js";

export function registerTimetableRelayTools(server: McpServer, forward: DeviceForwarder): void {
  registerForwardedTool(server, forward, {
    name: "timetable_events",
    title: "Timetable and deadlines",
    description: TIMETABLE_EVENTS_DESCRIPTION,
    inputSchema: timetableEventsInput,
    annotations: PROVIDER_READ_ONLY,
  });
  registerForwardedTool(server, forward, {
    name: "timetable_next",
    title: "Next timetable event",
    description: TIMETABLE_NEXT_DESCRIPTION,
    inputSchema: timetableNextInput,
    annotations: PROVIDER_READ_ONLY,
  });
  registerForwardedTool(server, forward, {
    name: "study_spaces",
    title: "Free study spaces",
    description: STUDY_SPACES_DESCRIPTION,
    inputSchema: studySpacesInput,
    annotations: PROVIDER_READ_ONLY,
  });
}
