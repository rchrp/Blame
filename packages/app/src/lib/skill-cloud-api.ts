import type {
  CloudSkill,
  CloudSkillConfiguration,
} from "@/context/platform-skills"
import type { CloudRequester } from "./deploy-cloud-api.ts"

type WireSkill = Omit<CloudSkill, "files"> & {
  files: { path: string; contentBase64: string }[]
}

/**
 * The skills a person keeps in their account. File contents travel in
 * base64: the API's JSON parser trims strings, which would change them.
 */
export function createSkillCloudApi(request: CloudRequester) {
  return {
    async skillConfiguration(): Promise<CloudSkillConfiguration | null> {
      return wireConfiguration(
        await request<unknown>("/account/skill-configurations")
      )
    },
    async saveSkillConfiguration(
      skills: CloudSkill[]
    ): Promise<CloudSkillConfiguration> {
      const saved = wireConfiguration(
        await request<unknown>("/account/skill-configurations", {
          body: JSON.stringify({ skills: skills.map(toWire) }),
          method: "PUT",
        })
      )
      if (!saved) throw new Error("Unable to read the saved skills.")
      return saved
    },
  }
}

function toWire(skill: CloudSkill): WireSkill {
  return {
    ...skill,
    files: skill.files.map((file) => ({
      path: file.path,
      contentBase64: encodeBase64(file.content),
    })),
  }
}

function wireConfiguration(value: unknown): CloudSkillConfiguration | null {
  if (value === null || value === undefined) return null
  const configuration = value as {
    createdAt?: unknown
    skills?: unknown
    updatedAt?: unknown
  }
  if (!Array.isArray(configuration.skills))
    throw new Error("Unable to read the skills of your account.")
  return {
    createdAt: String(configuration.createdAt ?? ""),
    updatedAt:
      typeof configuration.updatedAt === "string"
        ? configuration.updatedAt
        : null,
    skills: (configuration.skills as WireSkill[]).map((skill) => ({
      name: skill.name,
      ...(skill.description ? { description: skill.description } : {}),
      digest: skill.digest,
      files: skill.files.map((file) => ({
        path: file.path,
        content: decodeBase64(file.contentBase64),
      })),
    })),
  }
}

export function encodeBase64(text: string) {
  const bytes = new TextEncoder().encode(text)
  let binary = ""
  for (let index = 0; index < bytes.length; index += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
  return btoa(binary)
}

export function decodeBase64(value: string) {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++)
    bytes[index] = binary.charCodeAt(index)
  return new TextDecoder().decode(bytes)
}
