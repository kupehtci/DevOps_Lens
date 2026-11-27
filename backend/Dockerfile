FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src
COPY AdoLens.Api/AdoLens.Api.csproj AdoLens.Api/
RUN dotnet restore AdoLens.Api/AdoLens.Api.csproj
COPY AdoLens.Api/ AdoLens.Api/
RUN dotnet publish AdoLens.Api/AdoLens.Api.csproj -c Release -o /app --no-restore

FROM mcr.microsoft.com/dotnet/aspnet:10.0
WORKDIR /app
COPY --from=build /app .
RUN mkdir -p /keys && chown -R app:app /keys
USER app
ENV ASPNETCORE_HTTP_PORTS=8080 \
    Security__KeysPath=/keys
EXPOSE 8080
ENTRYPOINT ["dotnet", "AdoLens.Api.dll"]
