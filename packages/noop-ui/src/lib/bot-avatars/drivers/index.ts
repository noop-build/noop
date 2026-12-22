// One driver per harness logo; keys are AgentHarnessId values.
import type { Driver } from '../runtime'
import { aider } from './aider'
import { amp } from './amp'
import { ante } from './ante'
import { antigravity } from './antigravity'
import { aug, autohand } from './aug'
import { claude } from './claude'
import { cline } from './cline'
import { codebuddy } from './codebuddy'
import { codebuff } from './codebuff'
import { codex } from './codex'
import { commandCode } from './command-code'
import { continueDriver } from './continue'
import { copilot } from './copilot'
import { crush } from './crush'
import { cursor } from './cursor'
import { devin } from './devin'
import { droid } from './droid'
import { dsh } from './dsh'
import { freebuff } from './freebuff'
import { gemini } from './gemini'
import { goose } from './goose'
import { grok } from './grok'
import { hermes } from './hermes'
import { jcode } from './jcode'
import { kilo } from './kilo'
import { kimi } from './kimi'
import { kiro } from './kiro'
import { mimoCode } from './mimo-code'
import { mistralVibe } from './mistral-vibe'
import { muse } from './muse'
import { omp } from './omp'
import { openclaude } from './openclaude'
import { opencode } from './opencode'
import { pi } from './pi'
import { primeAgent } from './prime-agent'
import { qoder, qoderCn } from './qoder'
import { qwenCode } from './qwen-code'
import { rovo } from './rovo'
import { trae } from './trae'
import { zcode } from './zcode'

export const DRIVERS: Record<string, Driver> = {
  aider,
  amp,
  ante,
  antigravity,
  aug,
  autohand,
  claude,
  cline,
  codebuddy,
  codebuff,
  codex,
  'command-code': commandCode,
  continue: continueDriver,
  copilot,
  crush,
  cursor,
  devin,
  droid,
  dsh,
  freebuff,
  gemini,
  goose,
  grok,
  hermes,
  jcode,
  kilo,
  kimi,
  kiro,
  'mimo-code': mimoCode,
  'mistral-vibe': mistralVibe,
  muse,
  omp,
  openclaude,
  opencode,
  pi,
  'prime-agent': primeAgent,
  qoder,
  'qoder-cn': qoderCn,
  'qwen-code': qwenCode,
  rovo,
  trae,
  zcode,
}
