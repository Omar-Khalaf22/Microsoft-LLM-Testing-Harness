# Deployment entry points

Use `appservice/Build-P4AppService.ps1` to build a code archive and `appservice/Deploy-P4AppServiceCode.ps1` to upload it to an explicitly named existing App Service. Follow ../docs/EXISTING_AZURE_CODE_UPDATE.md. Neither command provisions infrastructure or writes application settings.

`appservice/startup.sh`, `requirements.txt` and `database_setup.py` support that existing application, one worker, and the explicit private administrator/runtime-role migration procedure.

The other PowerShell/Bicep files are **historical provisioning references**, including hardcoded deployment context and unfinished OIDC placeholders. They are retained for ancestry and infrastructure documentation. Do not run them as an update procedure for the deployed cookie workspace application.
