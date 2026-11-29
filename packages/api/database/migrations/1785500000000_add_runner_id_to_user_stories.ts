import { BaseSchema } from '@adonisjs/lucid/schema'

// The machine that runs the story: null for the computer of the app, as
// before, or `server:<id>` for a Blame server the person added. Only that
// machine's engine host starts the story.
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('user_stories', (table) => {
      table.string('runner_id', 80).nullable().after('run_mode')
    })
  }

  async down() {
    this.schema.alterTable('user_stories', (table) => {
      table.dropColumn('runner_id')
    })
  }
}
