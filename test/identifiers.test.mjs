import test from "node:test"
import assert from "node:assert/strict"
import { parseTaskId, parseSessionId, parseBriefId, parseRunId, parseWorktreeId, parseDelegationId } from "../src/store/identifiers.ts"

test("identifier boundaries preserve legacy JSON strings and reject invalid input", () => {
  const parsers = [parseTaskId, parseSessionId, parseBriefId, parseRunId, parseWorktreeId, parseDelegationId]
  const legacy = '["T-12.v1","ses_123","ope-sprint-14","run_1","T-12.v1","call:123"]'
  const values = JSON.parse(legacy)
  assert.equal(JSON.stringify(parsers.map((parse, i) => parse(values[i]))), legacy)
  for (const parse of parsers) {
    for (const bad of [null, 123, ["id"], " ", "a\0b"]) assert.equal(parse(bad), undefined)
  }
  for (const parse of [parseTaskId, parseWorktreeId, parseSessionId]) assert.equal(parse("../task"), undefined)
  assert.equal(parseBriefId("ses_123"), undefined)
  assert.equal(parseSessionId("x".repeat(200)), undefined)
})
