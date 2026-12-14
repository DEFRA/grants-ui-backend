import Boom from '@hapi/boom'
import Joi from 'joi'
import { resolveLatestPhase, resolveLatestVersion } from './config.service.js'

const majorQuerySchema = Joi.object({ major: Joi.number().integer().min(0).optional() })

export const latestDefinition = {
  method: 'GET',
  path: '/definitions/{grantCode}',
  options: {
    auth: 'bearer',
    validate: {
      params: Joi.object({ grantCode: Joi.string().required() }),
      query: majorQuerySchema
    }
  },
  handler: async (request) => {
    const definition = await resolveLatestVersion(request.params.grantCode, { major: request.query.major })
    if (!definition) {
      throw Boom.notFound('Form definition not found')
    }
    return definition
  }
}

export const latestPhaseDefinition = {
  method: 'GET',
  path: '/definitions/{grantCode}/{phaseCode}',
  options: {
    auth: 'bearer',
    validate: {
      params: Joi.object({ grantCode: Joi.string().required(), phaseCode: Joi.string().required() }),
      query: majorQuerySchema
    }
  },
  handler: async (request) => {
    const { grantCode, phaseCode } = request.params
    const phase = await resolveLatestPhase(grantCode, phaseCode, { major: request.query.major })
    if (!phase) {
      throw Boom.notFound('Phase definition not found')
    }
    return phase
  }
}
