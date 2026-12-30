import type { TranslateRequest, TranslateResponse } from '../../../shared/translate.ts'
import { api, jsonBody } from './http.ts'

export const translateApi = {
  translate(payload: TranslateRequest, signal?: AbortSignal): Promise<TranslateResponse> {
    return api<TranslateResponse>('/translate', {
      method: 'POST',
      body: jsonBody(payload),
      signal,
    })
  },
}
