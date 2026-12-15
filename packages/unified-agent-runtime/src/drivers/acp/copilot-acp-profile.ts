import {
  createAcpDriverDescriptor,
  type AcpAgentProfile,
} from './acp-agent-driver.js'
import { COPILOT_ACP_ARGS, COPILOT_SCRUBBED_ENVIRONMENT } from '../../harness-environment.js'

export const COPILOT_DRIVER_DESCRIPTOR = createAcpDriverDescriptor('copilot')

/** Verified against a recorded Copilot CLI 1.0.112 ACP run. */
export const COPILOT_ACP_PROFILE: AcpAgentProfile = {
  descriptor: COPILOT_DRIVER_DESCRIPTOR,
  label: 'GitHub Copilot',
  args: COPILOT_ACP_ARGS,
  loginCommand: 'copilot login',
  scrubEnvironment: COPILOT_SCRUBBED_ENVIRONMENT,
  // First release where the model option lists, switches and reports the running model.
  minimumVersion: '1.0.89',
}
