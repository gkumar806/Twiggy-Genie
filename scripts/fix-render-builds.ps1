$ErrorActionPreference = "Stop"

$envMap = @{}
Get-Content ".env" | ForEach-Object {
  if ($_ -match '^\s*([A-Z0-9_]+)\s*=\s*(.+)$') {
    $envMap[$matches[1]] = $matches[2].Trim().Trim('"').Trim("'")
  }
}

$headers = @{
  Authorization  = "Bearer $($envMap['RENDER_API_KEY'])"
  "Content-Type" = "application/json"
}

$apiPatch = @{
  serviceDetails = @{
    envSpecificDetails = @{
      buildCommand = "pnpm install --frozen-lockfile && pnpm db:generate && pnpm --filter @twiggy/shared build && pnpm --filter @twiggy/database build && pnpm --filter @twiggy/agent build && pnpm --filter @twiggy/api build"
    }
  }
} | ConvertTo-Json -Depth 10

Invoke-RestMethod -Method Patch -Uri "https://api.render.com/v1/services/srv-dcnqv4cipgvc73deavo0" -Headers $headers -Body $apiPatch | Out-Null
Write-Host "Updated twiggy-api buildCommand."

Invoke-RestMethod -Method Post -Uri "https://api.render.com/v1/services/srv-dcnqv4cipgvc73deavo0/deploys" -Headers $headers -Body '{"clearCache":"clear"}' | Out-Null
Write-Host "Triggered deploy for twiggy-api."

Invoke-RestMethod -Method Post -Uri "https://api.render.com/v1/services/srv-dcnqv4rtqb8s73dtm3b0/deploys" -Headers $headers -Body '{"clearCache":"clear"}' | Out-Null
Write-Host "Triggered deploy for twiggy-mcp."
