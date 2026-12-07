import type { HttpContext } from '@adonisjs/core/http'
import PreviewSurfaceService from '#services/preview_sessions/preview_surface_service'
import { runtimeErrorResponse } from '#controllers/preview_sessions_controller'

export default class PreviewSurfacesController {
  async action(context: HttpContext) {
    const { auth, request, params, response } = context
    const body: unknown = request.all()
    if (!body || typeof body !== 'object' || Array.isArray(body))
      return response.badRequest({ message: 'Invalid screen action.' })
    const { serviceId, arguments: args } = body as Record<string, unknown>
    if (
      typeof serviceId !== 'string' ||
      !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(serviceId) ||
      !args ||
      typeof args !== 'object' ||
      Array.isArray(args) ||
      JSON.stringify(args).length > 70000
    )
      return response.badRequest({ message: 'Invalid screen action.' })
    try {
      return await new PreviewSurfaceService().action(
        auth.getUserOrFail().id,
        params.id,
        serviceId,
        args as Record<string, unknown>
      )
    } catch (error) {
      // An unavailable or foreign preview answers 403, not a server error.
      return runtimeErrorResponse(context, error)
    }
  }
}
