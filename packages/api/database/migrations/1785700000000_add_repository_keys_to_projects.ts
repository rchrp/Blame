import { BaseSchema } from '@adonisjs/lucid/schema'

// What Git says about a project's code, as a JSON list of hashed keys
// (`root:`, `origin:`, `remote:`, `legacy:`): the desktop sends them when it
// opens a folder, and the project learns every one it is found by
// (app/services/project_identity.ts). Null for projects not opened since.
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('projects', (table) => {
      table.text('repository_keys').nullable().after('repository_fingerprint')
    })
  }

  async down() {
    this.schema.alterTable('projects', (table) => {
      table.dropColumn('repository_keys')
    })
  }
}
