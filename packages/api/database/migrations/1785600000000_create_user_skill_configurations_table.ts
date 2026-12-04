import { BaseSchema } from '@adonisjs/lucid/schema'

// The skills a person keeps in their account (Settings → Skills), one row per
// person, like their MCP servers.
export default class extends BaseSchema {
  protected tableName = 'user_skill_configurations'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.uuid('user_id').notNullable().primary().references('users.id').onDelete('CASCADE')
      table.json('skills').notNullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
