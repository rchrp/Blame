import UserSkillConfiguration from '#models/user_skill_configuration'
import {
  skillLimits,
  type saveUserSkillConfigurationValidator,
} from '#validators/user_skill_configuration'
import type { Infer } from '@vinejs/vine/types'

type SaveInput = Infer<typeof saveUserSkillConfigurationValidator>

export default class UserSkillConfigurationsService {
  get(userId: string) {
    return UserSkillConfiguration.find(userId)
  }

  async save(userId: string, input: SaveInput) {
    validateSkills(input.skills)
    const skills = input.skills.map((skill) => ({
      name: skill.name,
      ...(skill.description ? { description: skill.description } : {}),
      digest: skill.digest,
      files: skill.files.map((file) => ({ path: file.path, contentBase64: file.contentBase64 })),
    }))
    const existing = await UserSkillConfiguration.find(userId)
    if (!existing) return UserSkillConfiguration.create({ userId, skills })
    existing.skills = skills
    await existing.save()
    return existing
  }
}

function validateSkills(skills: SaveInput['skills']) {
  const names = new Set<string>()
  let total = 0
  for (const skill of skills) {
    const name = skill.name.toLocaleLowerCase()
    if (names.has(name)) throw new Error('Skill names must be unique')
    names.add(name)
    const paths = new Set<string>()
    let bytes = 0
    for (const file of skill.files) {
      if (!safePath(file.path)) throw new Error(`Invalid file path in skill ${skill.name}`)
      if (paths.has(file.path)) throw new Error(`Invalid duplicate file in skill ${skill.name}`)
      paths.add(file.path)
      const content = Buffer.from(file.contentBase64, 'base64')
      if (content.includes(0)) throw new Error(`Invalid binary file in skill ${skill.name}`)
      bytes += content.byteLength
    }
    if (!paths.has('SKILL.md')) throw new Error(`Invalid skill ${skill.name}: no SKILL.md`)
    if (bytes > skillLimits.bytesPerSkill)
      throw new Error(`Skill ${skill.name} is larger than 1 MB`)
    total += bytes
  }
  if (total > skillLimits.bytes) throw new Error('Skills are larger than 8 MB together')
}

// `a/b.md`: relative, no `.` or `..` part, no backslash.
function safePath(path: string) {
  return (
    !path.startsWith('/') &&
    !path.includes('\\') &&
    !/^[A-Za-z]:/.test(path) &&
    path.split('/').every((part) => part && part !== '.' && part !== '..')
  )
}
