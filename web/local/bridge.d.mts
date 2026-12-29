import type { Connect } from 'vite'
export function createBridge(options?: { profile?: string; pickFolder?: () => Promise<string> }): Connect.NextHandleFunction
export function profileDirectory(): string
