import { BaseModel, column } from '@adonisjs/lucid/orm'
import { DateTime } from 'luxon'

/**
 * A skill folder's text files, as the apps send them. Contents travel in
 * base64: the JSON body parser trims strings, which would change the files.
 */
export type CloudSkill = {
  name: string
  description?: string
  /** sha256 of the files, computed by the apps: tells them which side changed. */
  digest: string
  files: { path: string; contentBase64: string }[]
}

export default class UserSkillConfiguration extends BaseModel {
  static selfAssignPrimaryKey = true

  @column({ isPrimary: true })
  declare userId: string

  @column({
    consume: (value: string | CloudSkill[]) =>
      typeof value === 'string' ? (JSON.parse(value) as CloudSkill[]) : value,
    prepare: (value: CloudSkill[]) => JSON.stringify(value),
  })
  declare skills: CloudSkill[]

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null
}
