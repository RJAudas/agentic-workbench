FROM mcr.microsoft.com/dotnet/sdk:10.0.404
COPY --chmod=0555 run-checks.sh /usr/local/bin/aew-check
USER 10001:10001
ENTRYPOINT ["/usr/local/bin/aew-check"]
