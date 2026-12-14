export type Listed = { providerID: string; id: string; modelID?: string; variants: readonly { id: string }[] }

/**
 * Resolve a `provider/id` (no variant) against the live list: picker id first, then underlying
 * `Model.Info.modelID` so a tier or profile entry can name either the alias or the real model id.
 * When matched via modelID, returns the picker id OpenCode expects.
 */
export function findListedModel(listed: readonly Listed[], providerSlashId: string) {
  const byPicker = listed.find((model) => `${model.providerID}/${model.id}` === providerSlashId)
  if (byPicker) return byPicker
  return listed.find((model) => {
    const underlying = model.modelID && String(model.modelID).trim()
    return Boolean(underlying) && `${model.providerID}/${underlying}` === providerSlashId
  })
}

/** Picker ref to send to OpenCode for a listed model (`provider/id` or `provider/id#variant`). */
export function pickerRef(model: Listed, variant?: string) {
  const base = `${model.providerID}/${model.id}`
  return variant ? `${base}#${variant}` : base
}
