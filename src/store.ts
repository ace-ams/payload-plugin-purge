import type { PayloadPurgeConfig } from './index.js'

// Populated in the plugin's onInit hook so purge()/purgeHandler() don't need pluginOptions passed in.
let pluginConfig: PayloadPurgeConfig | undefined

export function setPluginConfig(config: PayloadPurgeConfig): void {
  pluginConfig = config
}

export function getPluginConfig(): PayloadPurgeConfig {
  if (!pluginConfig) {
    throw new Error(
      '[payload-purge] Plugin options have not been initialized yet. Purge can only run after Payload has finished initializing.',
    )
  }

  return pluginConfig
}
