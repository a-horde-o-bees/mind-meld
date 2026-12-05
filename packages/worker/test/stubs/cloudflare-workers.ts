/** Stands in for the Workers runtime module, so the router can be loaded and called under Node. */
export class DurableObject {
  constructor(
    readonly ctx: unknown,
    readonly env: unknown,
  ) {}
}

export const env = {}
