import { BaseSchema } from '@adonisjs/lucid/schema'

// Set when the person unlinks the project's GitHub repository, cleared when
// they link one: the desktop then stops linking it again from the remote.
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('projects', (table) => {
      table.boolean('github_auto_link_declined').notNullable().defaultTo(false)
    })
  }

  async down() {
    this.schema.alterTable('projects', (table) => {
      table.dropColumn('github_auto_link_declined')
    })
  }
}
