import { httpRouter } from 'convex/server'

import { httpAction } from './_generated/server'
import { authHandler, oidcDiscoveryHandler } from './model/auth/http'
import { avatarUploadHandler } from './model/avatars/http'
import { termStreamHandler } from './model/shell/streamHttp'

const http = httpRouter()
// Wrap imported handlers in http.ts so Convex's analyzer resolves their source map to http.js.
const auth = httpAction((ctx, req) => authHandler(ctx, req))
const oidcDiscovery = httpAction((ctx, req) => oidcDiscoveryHandler(ctx, req))
const avatarUpload = httpAction((ctx, req) => avatarUploadHandler(ctx, req))
const termStream = httpAction((ctx, req) => termStreamHandler(ctx, req))

http.route({
  pathPrefix: '/api/auth/',
  method: 'GET',
  handler: auth,
})

http.route({
  pathPrefix: '/api/auth/',
  method: 'POST',
  handler: auth,
})

http.route({
  pathPrefix: '/api/auth/',
  method: 'OPTIONS',
  handler: auth,
})

http.route({
  path: '/.well-known/openid-configuration',
  method: 'GET',
  handler: oidcDiscovery,
})

http.route({
  path: '/io/avatar/upload',
  method: 'POST',
  handler: avatarUpload,
})

http.route({
  path: '/io/avatar/upload',
  method: 'OPTIONS',
  handler: avatarUpload,
})

http.route({
  path: '/shell/stream',
  method: 'GET',
  handler: termStream,
})

http.route({
  path: '/shell/stream',
  method: 'OPTIONS',
  handler: termStream,
})

export default http
