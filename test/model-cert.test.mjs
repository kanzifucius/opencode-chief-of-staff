import assert from "node:assert/strict"
import { test } from "node:test"
import {
  actualFromMessages,
  certifyModel,
  compareModels,
  formatModelRef,
  listedModelIndex,
  parseModelRef,
  parseStrictActual,
  parseStrictTiers,
  pickActualModel,
  resolveUnderlying,
  sessionModelFrom,
} from "../src/config/model-cert.ts"

const PROVIDER = "github-copilot"

test("parse and format model refs including variants", () => {
  assert.deepEqual(parseModelRef(`${PROVIDER}/tier-strong#high`), {
    providerID: PROVIDER,
    id: "tier-strong",
    variant: "high",
  })
  assert.equal(formatModelRef({ providerID: PROVIDER, id: "tier-mid" }), `${PROVIDER}/tier-mid`)
  assert.equal(formatModelRef(`${PROVIDER}/tier-strong#high`), `${PROVIDER}/tier-strong#high`)
  assert.equal(parseModelRef("nope"), undefined)
})

test("alias resolution uses Model.Info.modelID", () => {
  const listed = listedModelIndex([
    { providerID: PROVIDER, id: "tier-strong", modelID: "claude-opus-5.5" },
    { providerID: PROVIDER, id: "claude-opus-5.5", modelID: "claude-opus-5.5" },
  ])
  assert.equal(
    resolveUnderlying(`${PROVIDER}/tier-strong#high`, listed),
    `${PROVIDER}/claude-opus-5.5#high`,
  )
  assert.equal(
    compareModels(`${PROVIDER}/tier-strong#high`, `${PROVIDER}/claude-opus-5.5`, listed),
    "match",
  )
  assert.equal(
    compareModels(`${PROVIDER}/tier-strong#high`, `${PROVIDER}/claude-sonnet-5.5`, listed),
    "mismatch",
  )
  assert.equal(compareModels(`${PROVIDER}/tier-strong`, undefined, listed), "unknown")
})

test("session and message helpers pick the actual model", () => {
  assert.equal(
    sessionModelFrom({ model: { providerID: PROVIDER, id: "tier-strong", variant: "high" } }),
    `${PROVIDER}/tier-strong#high`,
  )
  assert.equal(
    actualFromMessages([
      { type: "user", model: { providerID: PROVIDER, id: "ignored" } },
      { type: "assistant", model: { providerID: PROVIDER, id: "tier-mid" } },
      { type: "assistant", model: { providerID: PROVIDER, id: "claude-opus-5.5", variant: "high" } },
    ]),
    `${PROVIDER}/claude-opus-5.5#high`,
  )
  assert.equal(
    pickActualModel({
      live: `${PROVIDER}/claude-opus-5.5#high`,
      messages: [{ type: "assistant", model: { providerID: PROVIDER, id: "tier-mid" } }],
      sessionInfo: { model: { providerID: PROVIDER, id: "tier-strong" } },
    }),
    `${PROVIDER}/claude-opus-5.5#high`,
  )
  assert.equal(
    pickActualModel({
      sessionInfo: { model: { providerID: PROVIDER, id: "tier-strong" } },
    }),
    `${PROVIDER}/tier-strong`,
  )
})

test("certifyModel records requested, actual, resolved and match", () => {
  const listed = [
    { providerID: PROVIDER, id: "tier-strong", modelID: "claude-opus-5.5" },
    { providerID: PROVIDER, id: "claude-opus-5.5", modelID: "claude-opus-5.5" },
  ]
  const ok = certifyModel({
    requested: `${PROVIDER}/tier-strong#high`,
    actual: `${PROVIDER}/claude-opus-5.5#high`,
    listed,
  })
  assert.equal(ok.match, "match")
  assert.equal(ok.requested, `${PROVIDER}/tier-strong#high`)
  assert.equal(ok.actual, `${PROVIDER}/claude-opus-5.5#high`)
  assert.equal(ok.resolved, `${PROVIDER}/claude-opus-5.5#high`)

  const bad = certifyModel({
    requested: `${PROVIDER}/tier-strong#high`,
    actual: `${PROVIDER}/tier-mid`,
    listed,
  })
  assert.equal(bad.match, "mismatch")
})

test("parseStrictActual accepts off, flag and refuse", () => {
  assert.equal(parseStrictActual(undefined), "refuse")
  assert.equal(parseStrictActual(false), "off")
  assert.equal(parseStrictActual("off"), "off")
  assert.equal(parseStrictActual(true), "flag")
  assert.equal(parseStrictActual("flag"), "flag")
  assert.equal(parseStrictActual("refuse"), "refuse")
})

test("parseStrictTiers accepts off and refuse", () => {
  assert.equal(parseStrictTiers(undefined), "refuse")
  assert.equal(parseStrictTiers(false), "off")
  assert.equal(parseStrictTiers("off"), "off")
  assert.equal(parseStrictTiers(true), "refuse")
  assert.equal(parseStrictTiers("refuse"), "refuse")
  assert.equal(parseStrictTiers("flag"), "refuse")
})

test("compareModels stays unknown without a live list so aliases cannot false-positive", () => {
  assert.equal(compareModels(`${PROVIDER}/tier-cheap`, `${PROVIDER}/claude-haiku-5.5`), "unknown")
  assert.equal(compareModels(`${PROVIDER}/tier-cheap`, `${PROVIDER}/claude-haiku-5.5`, listedModelIndex([])), "unknown")
  const listed = listedModelIndex([{ providerID: PROVIDER, id: "tier-cheap", modelID: "claude-haiku-5.5" }])
  assert.equal(compareModels(`${PROVIDER}/tier-cheap`, `${PROVIDER}/claude-haiku-5.5`, listed), "match")
})
