import type UserSkillConfiguration from '#models/user_skill_configuration'
import { BaseTransformer } from '@adonisjs/core/transformers'

export default class UserSkillConfigurationTransformer extends BaseTransformer<UserSkillConfiguration> {
  toObject() {
    return {
      skills: this.resource.skills,
      createdAt: this.resource.createdAt.toISO(),
      updatedAt: this.resource.updatedAt?.toISO() ?? null,
    }
  }
}
