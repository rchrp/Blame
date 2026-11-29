import CloudAgentScheduler from '#services/preview_sessions/cloud_agent_scheduler'
import { BaseCommand, flags } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'

export default class StartCloudAgents extends BaseCommand {
  static commandName = 'cloud-agents:start'
  static description =
    'Move Cloud Sandbox stories queued while no app is open one step towards their agent'
  static options: CommandOptions = { startApp: true }

  @flags.number({ description: 'Maximum stories looked at by this invocation', default: 20 })
  declare limit: number

  async run() {
    const results = await new CloudAgentScheduler().run(this.limit)
    for (const result of results)
      this.logger.info(
        `${result.storyId}: ${result.step}${result.failure ? ` (${result.failure})` : ''}`
      )
    if (results.some(({ step }) => step === 'failed')) this.exitCode = 1
  }
}
