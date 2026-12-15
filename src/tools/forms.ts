import { setTimeout } from "node:timers/promises"

export type FormPollStatus = "answered" | "cancelled" | "pending"

export type FormPollDetail = {
  state: {
    status: FormPollStatus
    answer?: Record<string, unknown>
  }
}

export type FormOption = {
  value: string
  label: string
  description?: string
}

export type FormWhen = {
  key: string
  op: "eq" | "neq"
  value: string | number | boolean
}

export type FormStringField = {
  key: string
  type: "string"
  title: string
  description?: string
  default?: string
  options?: FormOption[]
  when?: FormWhen[]
}

export type FormBooleanField = {
  key: string
  type: "boolean"
  title: string
  description?: string
  default?: boolean
  when?: FormWhen[]
}

export type FormMultiselectField = {
  key: string
  type: "multiselect"
  title: string
  description?: string
  options: FormOption[]
  default?: string[]
  minItems?: number
  maxItems?: number
  when?: FormWhen[]
}

export type FormField = FormStringField | FormBooleanField | FormMultiselectField

/** Marks a session form as OpenCode's questions tool form. */
export const QUESTION_METADATA = { kind: "question" } as const

export type FormDef = {
  title: string
  fields: [FormField, ...FormField[]]
  metadata?: { kind: "question" }
}

/**
 * Poll a session form until answered, cancelled, or timed out.
 * Default timeout is 60s (same as /chief-init). Tests may pass a shorter timeoutMs.
 */
export async function awaitFormAnswer(
  get: () => Promise<FormPollDetail>,
  opts: { timeoutMs?: number; timedOutMessage: string },
): Promise<{ kind: "answered"; answer: Record<string, unknown> } | { kind: "cancelled" }> {
  const timeoutMs = opts.timeoutMs && opts.timeoutMs > 0 ? opts.timeoutMs : 60_000
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const detail = await get()
    switch (detail.state.status) {
      case "answered":
        return { kind: "answered", answer: detail.state.answer ?? {} }
      case "cancelled":
        return { kind: "cancelled" }
      case "pending":
        break
      default: {
        const never: never = detail.state.status
        throw new Error(never)
      }
    }
    if (Date.now() >= deadline) throw new Error(opts.timedOutMessage)
    await setTimeout(200)
  }
}
