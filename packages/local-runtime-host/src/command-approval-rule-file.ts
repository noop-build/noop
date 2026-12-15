import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  addCommandApprovalRule,
  parseCommandApprovalRulesFile,
  type CommandApprovalRule,
  type CommandApprovalRuleScope,
} from '@noop-build/agent-runtime-contracts'

/**
 * `<NOOP_HOME>/approval-rules.json`, read on every approval so rules removed in
 * Desktop settings stop applying immediately. Desktop main lists and removes
 * rules in the same file.
 */
export function createCommandApprovalRuleFile(file: string) {
  const read = () => {
    try {
      return parseCommandApprovalRulesFile(JSON.parse(readFileSync(file, 'utf8')))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return parseCommandApprovalRulesFile(undefined)
      }
      throw error
    }
  }
  return {
    list(): readonly CommandApprovalRule[] {
      return read().rules
    },
    add(rule: { prefix: string[]; scope: CommandApprovalRuleScope }) {
      const { file: next } = addCommandApprovalRule(read(), {
        id: `rule_${randomUUID()}`,
        prefix: rule.prefix,
        scope: rule.scope,
        createdAt: new Date().toISOString(),
      })
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      const temporary = `${file}.${process.pid}.tmp`
      writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
      renameSync(temporary, file)
    },
  }
}
