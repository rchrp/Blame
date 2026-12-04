import UserSkillConfigurationsService from '#services/user_skill_configurations_service'
import UserSkillConfigurationTransformer from '#transformers/user_skill_configuration_transformer'
import { saveUserSkillConfigurationValidator } from '#validators/user_skill_configuration'
import type { HttpContext } from '@adonisjs/core/http'

// Settings → Skills: the skills a person keeps in their account.
export default class UserSkillConfigurationsController {
  async show({ auth, response, serialize }: HttpContext) {
    // A skill's text may hold anything its author wrote: never cached.
    response.header('Cache-Control', 'no-store')
    const configuration = await new UserSkillConfigurationsService().get(auth.getUserOrFail().id)
    if (!configuration) return { data: null }
    return serialize(UserSkillConfigurationTransformer.transform(configuration))
  }

  async update({ auth, request, response, serialize }: HttpContext) {
    response.header('Cache-Control', 'no-store')
    let configuration
    try {
      configuration = await new UserSkillConfigurationsService().save(
        auth.getUserOrFail().id,
        await request.validateUsing(saveUserSkillConfigurationValidator)
      )
    } catch (error) {
      if (error instanceof Error && /^(Invalid |Skill)/.test(error.message)) {
        return response.unprocessableEntity({ message: error.message })
      }
      throw error
    }
    return serialize(UserSkillConfigurationTransformer.transform(configuration))
  }
}
