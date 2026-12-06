import vine from '@vinejs/vine'

export const ensureProjectValidator = vine.create({
  name: vine.string().trim().minLength(1).maxLength(255),
  repositoryFingerprint: vine.string().trim().minLength(1).maxLength(255).nullable().optional(),
  // Absent from versions before 2026-12: see app/services/project_identity.ts.
  repositoryKeys: vine
    .array(vine.string().regex(/^(root|origin|remote):[0-9a-f]{16,64}$/))
    .maxLength(32)
    .optional(),
  knownProjectId: vine.string().trim().maxLength(64).nullable().optional(),
})
