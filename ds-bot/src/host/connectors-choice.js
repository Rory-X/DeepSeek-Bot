// Chooses which connector host the plugin installs. `legacy` is the default and is the
// fork host used in production; `bridge` is the opt-in compatibility shell: the upstream
// catalog+gateway host runs the six covered connectors, the fork host keeps only
// Telegram/ima/WeRead, and the old tool names are mounted as aliases.
import * as legacy from './connectors.js'
import * as bridge from './connectors-bridge.js'

export const CONNECTOR_FRAMEWORKS = ['legacy', 'bridge']

export function connectorFrameworkOf(config = {}) {
  const choice = config.connectorFramework
  if (choice === undefined) return 'legacy'
  if (!CONNECTOR_FRAMEWORKS.includes(choice)) throw new Error(`Unknown connector framework: ${choice}`)
  return choice
}

export function install(rt) {
  const api = connectorFrameworkOf(rt.config) === 'bridge' ? bridge.install(rt) : legacy.install(rt)
  Object.assign(rt, {
    connectorsView: api.connectorsView,
    connectorEndpoint: api.connectorEndpoint,
    answerConnectorApproval: api.answerConnectorApproval,
    dismissConnectorApproval: api.dismissConnectorApproval,
    cancelConnectorApprovals: api.cancelConnectorApprovals,
    connectorOffFor: api.connectorOffFor,
    publishDsBotIssue: api.publishDsBotIssue ?? (async () => undefined),
    secretsChanged: api.secretsChanged,
  })
  return api
}
