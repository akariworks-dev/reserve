import * as cms from 'payload'

// Payload 3's createPayloadRequest expects an HTTP request. Storage operations
// need a local request bound to the caller's existing Payload instance.
export function localRequest(payload) {
  return typeof cms.createLocalReq === 'function'
    ? cms.createLocalReq({}, payload)
    : cms.createPayloadRequest({ payload })
}
