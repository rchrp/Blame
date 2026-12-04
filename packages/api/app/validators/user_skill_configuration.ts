import vine from '@vinejs/vine'

export const skillLimits = {
  skills: 200,
  filesPerSkill: 64,
  bytesPerSkill: 1024 * 1024,
  bytes: 8 * 1024 * 1024,
}

export const saveUserSkillConfigurationValidator = vine.create({
  skills: vine
    .array(
      vine.object({
        name: vine.string().trim().minLength(1).maxLength(80),
        description: vine.string().maxLength(1024).optional(),
        digest: vine.string().regex(/^[a-f0-9]{64}$/),
        files: vine
          .array(
            vine.object({
              path: vine.string().minLength(1).maxLength(500),
              // Base64 of the file's UTF-8 text (4 characters for 3 bytes).
              contentBase64: vine
                .string()
                .regex(/^[A-Za-z0-9+/]*={0,2}$/)
                .maxLength(Math.ceil(skillLimits.bytesPerSkill / 3) * 4),
            })
          )
          .minLength(1)
          .maxLength(skillLimits.filesPerSkill),
      })
    )
    .maxLength(skillLimits.skills),
})
