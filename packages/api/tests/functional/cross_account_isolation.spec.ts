import { deployment } from '#lib/deployment'
import { createLicensedUser } from '#tests/helpers/create_licensed_user'
import {
  account,
  cutOffTheInternet,
  rowsTouching,
  snapshot,
  type Account,
  type Answer,
  type Call,
} from '#tests/helpers/cross_account'
import { buildOwnerWorld } from '#tests/helpers/cross_account_owner'
import router from '@adonisjs/core/services/router'
import testUtils from '@adonisjs/core/services/test_utils'
import { test } from '@japa/runner'
import { randomBytes } from 'node:crypto'

/**
 * One account must never read, change or use what another account owns.
 *
 * The owner builds a little of everything through the API: a project, its
 * stories, epics, chats, agent logs, keys, attachments, audits, deployments
 * and previews. Then the intruder replays every one of the owner's requests
 * with its own token, first as they are, then aimed at its own project with
 * the owner's other ids left in. The test fails if:
 * - a route that names an owner's record in its path answers anything but
 *   403 or 404;
 * - an answer carries the owner's text;
 * - a row of the owner changed or vanished, or a new row points at one;
 * - a route of the router is neither exercised here nor exempt with a reason.
 */

const hostedOnly = deployment.hostedServices
  ? false
  : 'Accounts exist only on the hosted API: the local one serves one person'

/** Routes with no record of an account to reach, and why. */
const exempt: Record<string, string> = {
  'GET /': 'says hello',
  'ANY /api/v1/auth/*': 'sign-in, protected by Better Auth and its own tests',
  'GET /api/v1/auth/desktop': 'sign-in page',
  'GET /api/v1/auth/desktop-complete': 'sign-in page',
  'GET /api/v1/auth/reset-password-page': 'sign-in page',
  'GET /api/v1/auth/verified': 'sign-in page',
  'POST /api/v1/auth/desktop-exchange': 'exchanges a one-time sign-in code',
  'POST /api/v1/auth/desktop-device-exchange': 'exchanges a one-time device code',
  'GET /api/v1/integrations/github/callback': 'GitHub redirect, bound to a signed state',
  'GET /api/v1/integrations/vercel/callback': 'Vercel redirect, bound to a one-time state',
  'POST /api/v1/webhooks/stripe': 'Stripe webhook, signed by Stripe',
  'POST /api/v1/consumer-contract/withdrawal': 'checks the account password itself',
  'POST /api/v1/account/closure-status': 'answers only with a receipt token',
  'POST /internal/preview-edge/resolve': 'preview edge, signed by its shared secret',
  'POST /internal/preview-edge/consume-ticket': 'preview edge, signed by its shared secret',
  'POST /api/v1/billing/checkout': "the caller's own subscription, through Stripe",
  'POST /api/v1/billing/portal': "the caller's own subscription, through Stripe",
  'POST /api/v1/account/closure': "closes the caller's own account",
  'POST /api/v1/account/logout': "revokes the caller's own token",
}

/** Routes whose refusal is not a 403 or 404, or whose path may name another's record. */
const otherwiseDenied: Record<string, (answer: Answer) => boolean> = {
  // A connection the caller does not have reads as one to reconnect.
  'GET /api/v1/integrations/vercel/connections/:id/projects': (answer) => answer.status === 409,
  // Blobs are named by their bytes: storing the same bytes gives the caller its own copy.
  'PUT /api/v1/engine/blobs/:sha256': () => true,
}

test.group('cross-account isolation', (group) => {
  group.each.setup(() => testUtils.db().truncate())

  test('an account can neither read nor change what another owns', async ({ assert }) => {
    const reconnect = cutOffTheInternet()
    try {
      const tag = randomBytes(6).toString('hex')
      // Same length, so sizes and lengths stay valid when one replaces the other.
      const secret = `ownersec${tag}`
      const intruderText = `intruder${tag}`
      const owner = await account(await createLicensedUser())
      const intruder = await account(await createLicensedUser())

      const world = await buildOwnerWorld(owner, secret)
      const problems: string[] = [...world.refused]
      const intruderProject = await createProject(intruder, `intruder project ${tag}`)
      const ownerIds = world.ids.filter((id) => id.length >= 8)

      const before = await snapshot()
      for (const call of world.calls) {
        const replay = swapText(call, secret, intruderText)
        const answer = await intruder.send(replay)
        judge(problems, 'replayed', replay, answer, secret, ownerIds)

        // The same request on the intruder's own project, when it still names
        // another record of the owner.
        if (!mentions(call, world.projectId)) continue
        const aimed = swapText(
          swapText(call, world.projectId, intruderProject),
          secret,
          intruderText
        )
        if (!ownerIds.some((id) => mentions(aimed, id))) continue
        judge(
          problems,
          'aimed at its own project',
          aimed,
          await intruder.send(aimed),
          secret,
          ownerIds
        )
      }

      problems.push(...rowsTouching(before, await snapshot(), [owner.user.id, ...ownerIds]))

      const covered = new Set(world.calls.map((call) => call.route))
      for (const route of registeredRoutes()) {
        if (!covered.has(route) && !exempt[route]) problems.push(`${route}: not exercised here`)
      }

      // The owner's own requests must be valid, so that a refusal above came
      // from the owner check and not from a malformed body.
      for (const call of world.calls.slice(world.setupCount)) {
        const answer = await owner.send(call)
        if (answer.status === 400 || answer.status === 422)
          problems.push(`${call.route}: the owner's own request is refused (${answer.text})`)
      }

      assert.deepEqual(problems, [])
    } finally {
      reconnect()
    }
  })
    .timeout(180_000)
    .skip(Boolean(hostedOnly), hostedOnly || undefined)
})

function judge(
  problems: string[],
  how: string,
  call: Call,
  answer: Answer,
  secret: string,
  ownerIds: string[]
) {
  const where = `${call.route} (${how}) ${call.path}`
  if (answer.text.includes(secret)) problems.push(`${where}: answered the owner's text`)
  const pathNamesOwner = ownerIds.some((id) => call.path.split('?')[0].includes(id))
  const refused = answer.status === 403 || answer.status === 404
  if (pathNamesOwner && !refused && !otherwiseDenied[call.route]?.(answer))
    problems.push(`${where}: answered ${answer.status} ${answer.text.slice(0, 200)}`)
}

function mentions(call: Call, id: string) {
  if (call.path.includes(id)) return true
  if (call.json !== undefined && JSON.stringify(call.json).includes(id)) return true
  return call.raw !== undefined && call.raw.body.toString().includes(id)
}

function swapText(call: Call, from: string, to: string): Call {
  const swap = (text: string) => text.split(from).join(to)
  return {
    route: call.route,
    path: swap(call.path),
    json: call.json === undefined ? undefined : JSON.parse(swap(JSON.stringify(call.json))),
    raw: call.raw && {
      contentType: call.raw.contentType,
      body: Buffer.isBuffer(call.raw.body)
        ? Buffer.from(swap(call.raw.body.toString('latin1')), 'latin1')
        : swap(call.raw.body),
    },
  }
}

function registeredRoutes() {
  const routes = new Set<string>()
  for (const list of Object.values(router.toJSON())) {
    for (const route of list) {
      const methods = route.methods.filter((method) => method !== 'HEAD')
      if (methods.length > 2) routes.add(`ANY ${route.pattern}`)
      else for (const method of methods) routes.add(`${method} ${route.pattern}`)
    }
  }
  return routes
}

async function createProject(owner: Account, name: string) {
  const answer = await owner.send({
    route: 'POST /api/v1/projects',
    path: '/api/v1/projects',
    json: { name },
  })
  return (JSON.parse(answer.text) as { data: { id: string } }).data.id
}
