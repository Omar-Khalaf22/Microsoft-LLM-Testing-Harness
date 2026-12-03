// HISTORICAL PROVISIONING REFERENCE. Do not use for current cookie-app code updates; see docs/EXISTING_AZURE_CODE_UPDATE.md.
targetScope = 'resourceGroup'

@minLength(3)
@maxLength(16)
param prefix string = 'ms1-harness-p4'
param location string = 'westus3'
@secure()
@minLength(16)
@maxLength(128)
param administratorPassword string
@secure()
@minLength(32)
param applicationPassword string
@description('The operator public IPv4 address, without a CIDR suffix. Only this address can reach the initial app and SCM endpoint.')
param operatorIp string

var suffix = uniqueString(resourceGroup().id, prefix)
var postgresName = '${prefix}-pg-${suffix}'
var tags = { project: 'Microsoft1-LLMHarness', deployment: 'p4-appservice' }

resource network 'Microsoft.Network/virtualNetworks@2024-05-01' = {
  name: '${prefix}-vnet'
  location: location
  tags: tags
  properties: {
    addressSpace: { addressPrefixes: ['10.74.0.0/16'] }
    subnets: [
      {
        name: 'web'
        properties: {
          addressPrefix: '10.74.0.0/26'
          delegations: [{ name: 'web', properties: { serviceName: 'Microsoft.Web/serverFarms' } }]
        }
      }
      {
        name: 'postgres'
        properties: {
          addressPrefix: '10.74.1.0/27'
          delegations: [{ name: 'postgres', properties: { serviceName: 'Microsoft.DBforPostgreSQL/flexibleServers' } }]
        }
      }
    ]
  }
}
resource dns 'Microsoft.Network/privateDnsZones@2024-06-01' = {
  name: '${prefix}.postgres.database.azure.com'
  location: 'global'
  tags: tags
}
resource dnsLink 'Microsoft.Network/privateDnsZones/virtualNetworkLinks@2024-06-01' = {
  parent: dns
  name: '${prefix}-link'
  location: 'global'
  properties: { registrationEnabled: false, virtualNetwork: { id: network.id } }
}
resource postgres 'Microsoft.DBforPostgreSQL/flexibleServers@2026-10-01' = {
  name: postgresName
  location: location
  tags: tags
  sku: { name: 'Standard_B2ats_v2', tier: 'Burstable' }
  properties: {
    version: '16'
    administratorLogin: 'harness_admin'
    administratorLoginPassword: administratorPassword
    authConfig: { activeDirectoryAuth: 'Disabled', passwordAuth: 'Enabled' }
    storage: { storageSizeGB: 32, autoGrow: 'Disabled', type: 'Premium_LRS' }
    backup: { backupRetentionDays: 7, geoRedundantBackup: 'Disabled' }
    highAvailability: { mode: 'Disabled' }
    network: {
      delegatedSubnetResourceId: '${network.id}/subnets/postgres'
      privateDnsZoneArmResourceId: dns.id
      publicNetworkAccess: 'Disabled'
    }
  }
  dependsOn: [dnsLink]
}
resource database 'Microsoft.DBforPostgreSQL/flexibleServers/databases@2024-08-01' = {
  parent: postgres
  name: 'llm_harness'
  properties: { charset: 'UTF8', collation: 'en_US.utf8' }
}
resource plan 'Microsoft.Web/serverfarms@2024-11-01' = {
  name: '${prefix}-plan'
  location: location
  tags: tags
  kind: 'linux'
  sku: { name: 'B1', tier: 'Basic', capacity: 1 }
  properties: { reserved: true, perSiteScaling: false }
}
resource web 'Microsoft.Web/sites@2024-11-01' = {
  name: '${prefix}-web-${suffix}'
  location: location
  tags: tags
  kind: 'app,linux'
  properties: {
    serverFarmId: plan.id
    httpsOnly: true
    publicNetworkAccess: 'Enabled'
    virtualNetworkSubnetId: '${network.id}/subnets/web'
    siteConfig: {
      linuxFxVersion: 'PYTHON|3.12'
      appCommandLine: 'bash startup.sh'
      alwaysOn: true
      minTlsVersion: '1.2'
      scmMinTlsVersion: '1.2'
      ftpsState: 'Disabled'
      http20Enabled: true
      remoteDebuggingEnabled: false
      numberOfWorkers: 1
      vnetRouteAllEnabled: false
      ipSecurityRestrictionsDefaultAction: 'Deny'
      ipSecurityRestrictions: [{ name: 'OperatorOnly', ipAddress: '${operatorIp}/32', priority: 100, action: 'Allow' }]
      scmIpSecurityRestrictionsUseMain: true
      appSettings: [
        { name: 'SCM_DO_BUILD_DURING_DEPLOYMENT', value: 'true' }
        { name: 'PYTHONDONTWRITEBYTECODE', value: '1' }
        { name: 'PYTHONUNBUFFERED', value: '1' }
        { name: 'APP_ENV', value: 'production' }
        { name: 'AUTH_MODE', value: 'oidc' }
        { name: 'DEV_SUBJECT', value: '' }
        { name: 'PROJECT_ID', value: 'microsoft1-capstone' }
        { name: 'OIDC_ISSUER', value: '' }
        { name: 'OIDC_AUDIENCE', value: '' }
        { name: 'OIDC_JWKS_URL', value: '' }
        { name: 'AUTHORIZED_SUBJECTS', value: '[]' }
        { name: 'CORS_ORIGINS', value: '[]' }
        { name: 'ASSISTANT_MODEL', value: 'gpt-4.1-mini' }
        { name: 'JUDGE_MODEL', value: 'gpt-4.1-mini' }
        {
          name: 'DATABASE_URL'
          value: 'postgresql+psycopg://llm_harness_app:${uriComponent(applicationPassword)}@${postgres.properties.fullyQualifiedDomainName}:5432/llm_harness?sslmode=verify-full&sslrootcert=/etc/ssl/certs/ca-certificates.crt'
        }
      ]
    }
  }
  dependsOn: [database]
}
resource ftpPolicy 'Microsoft.Web/sites/basicPublishingCredentialsPolicies@2024-11-01' = {
  parent: web
  name: 'ftp'
  properties: { allow: false }
}
resource scmPolicy 'Microsoft.Web/sites/basicPublishingCredentialsPolicies@2024-11-01' = {
  parent: web
  name: 'scm'
  properties: { allow: false }
}

output appName string = web.name
output appUrl string = 'https://${web.properties.defaultHostName}'
output databaseServer string = postgres.name
output databaseHost string = postgres.properties.fullyQualifiedDomainName
output databaseName string = database.name
output planName string = plan.name
output networkName string = network.name
