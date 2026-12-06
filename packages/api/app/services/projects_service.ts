import Project from '#models/project'
import { learnedKeys, matchingProject } from '#services/project_identity'
import type { Infer } from '@vinejs/vine/types'
import type { ensureProjectValidator } from '#validators/project'

type EnsureProjectInput = Infer<typeof ensureProjectValidator>

export default class ProjectsService {
  async list(userId: string) {
    return Project.query().where('userId', userId).orderBy('updatedAt', 'desc')
  }

  /**
   * The account's project for the folder the desktop opened, found by what
   * Git says about its code (app/services/project_identity.ts); a new one
   * when none matches. A found project learns the folder's keys, so the next
   * clone, protocol or computer finds it too.
   */
  async ensure(userId: string, input: EnsureProjectInput) {
    const fingerprint = input.repositoryFingerprint ?? null
    const identity = {
      fingerprint,
      keys: input.repositoryKeys ?? [],
      knownProjectId: input.knownProjectId ?? null,
      name: input.name,
    }
    const existing = matchingProject(await this.list(userId), identity)

    if (!existing) {
      return Project.create({
        name: input.name,
        repositoryFingerprint: fingerprint,
        repositoryKeys: [...identity.keys].sort(),
        userId,
      })
    }

    existing.merge({
      name: input.name,
      repositoryKeys: learnedKeys(existing, identity),
      ...(existing.repositoryFingerprint ? {} : { repositoryFingerprint: fingerprint }),
    })
    await existing.save()
    return existing
  }

  async findForUser(userId: string, id: string) {
    return Project.query().where('userId', userId).where('id', id).firstOrFail()
  }
}
