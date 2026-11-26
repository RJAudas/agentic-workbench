#!/bin/sh
set -eu

export HOME=/scratch DOTNET_CLI_HOME=/scratch NUGET_PACKAGES=/scratch/packages
export DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_SKIP_FIRST_TIME_EXPERIENCE=1
export DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE=true DOTNET_GENERATE_ASPNET_CERTIFICATE=false
export AEW_ISOLATED=1
mkdir -p /scratch/source
cp -R /source/. /scratch/source/
cd /scratch/source

project=tests/NotificationService.Checks/NotificationService.Checks.csproj
dotnet restore "$project" --configfile NuGet.Config --disable-parallel
dotnet build "$project" --no-restore --disable-build-servers
exec dotnet tests/NotificationService.Checks/bin/Debug/net10.0/NotificationService.Checks.dll
