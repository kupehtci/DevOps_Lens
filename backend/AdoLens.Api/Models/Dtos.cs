namespace AdoLens.Api.Models;

// ---------- Auth ----------
public record RegisterRequest(string Email, string DisplayName, string Password);
public record LoginRequest(string Email, string Password);
public record UserDto(Guid Id, string Email, string DisplayName);

// ---------- Organizaciones ----------
public record CreateOrganizationRequest(string Name, string? DisplayName, string Pat, DateTime? PatExpiresAt, string? Color);
public record UpdateOrganizationRequest(string? DisplayName, string? Pat, DateTime? PatExpiresAt, string? Color);
public record OrganizationDto(
    Guid Id, string Name, string? DisplayName, string PatHint, DateTime? PatExpiresAt, string? Color,
    DateTime CreatedAt, DateTime? LastValidatedAt, bool IsValid, string? LastError);

/// <summary>Referencia ligera a la organización de la que procede un dato.</summary>
public record OrgRef(Guid Id, string Name, string Label, string? Color);

/// <summary>Resultado agregado: datos + errores por organización (una org caída no rompe el resto).</summary>
public record Aggregated<T>(List<T> Items, List<OrgError> Errors);
public record OrgError(OrgRef Org, string Message);

// ---------- Proyectos ----------
public record ProjectDto(OrgRef Org, string Id, string Name, string? Description, string? State,
    string? Visibility, DateTime? LastUpdateTime, string Url);

public record RepositoryDto(string Id, string Name, string? DefaultBranch, long Size, bool IsDisabled, bool IsFork,
    string? WebUrl, string? RemoteUrl, string? SshUrl);

// ---------- Búsqueda de ficheros ----------
public record FileMatchDto(OrgRef Org, string? ProjectId, string ProjectName, string RepoId, string RepoName,
    string? Branch, string Path, string? WebUrl, string? Content, bool ContentTruncated, string? ContentError);
public record FileSearchDto(List<FileMatchDto> Items, List<OrgError> Errors, int ReposScanned, int ReposSkipped,
    List<string> RepoErrors, bool Truncated, bool ContentSkipped);

// ---------- Service connections ----------
public record ServiceConnectionDto(string Id, string Name, string Type, string? Url, string? Description,
    string? AuthScheme, bool IsReady, bool IsShared, string? Owner, string? CreatedBy, string? Target,
    List<string> SharedWith, string? WebUrl);
public record ProjectConnectionsDto(OrgRef Org, string ProjectId, string ProjectName, string? ProjectUrl,
    List<ServiceConnectionDto> Connections, string? Error);

// ---------- Topología (tecnologías por repositorio) ----------
/// <summary>Role: principal | secundaria | infra. Category: lang | framework | script | infra.</summary>
public record TechDto(string Name, string? Version, string? Role, string Evidence, string Category);
public record RepoTopologyDto(OrgRef Org, string? ProjectId, string ProjectName, string RepoId, string RepoName,
    string? Branch, string? WebUrl, long Size, int FileCount, List<TechDto> Techs, string? Error, bool Empty);

// ---------- Pipelines de un proyecto ----------
public record PipelineRunSummaryDto(int Id, string? BuildNumber, string Status, string? Result, DateTime? StartTime,
    DateTime? FinishTime, string? Branch, string? RequestedFor, string? Url);
public record BuildPipelineDto(int Id, string Name, string? Folder, string Kind, string? YamlPath, string? Repository,
    string? QueueStatus, PipelineRunSummaryDto? LatestRun, string? WebUrl);
/// <summary>Estado de un entorno en la última release que llegó a desplegarse en él.</summary>
public record ReleaseEnvStatusDto(int EnvironmentId, string Name, string Status, int? ReleaseId, string? ReleaseName,
    DateTime? When, string? Url);
public record ReleasePipelineDto(int Id, string Name, string? Folder, string? WebUrl, int? LastReleaseId,
    string? LastReleaseName, DateTime? LastReleaseOn, List<ReleaseEnvStatusDto> Environments,
    List<ReleaseArtifactDto>? Artifacts = null);
/// <summary>Origen de un artefacto de release. Para Type=Build, SourceDefinitionId es la pipeline que lo compila.</summary>
public record ReleaseArtifactDto(string Alias, string Type, bool IsPrimary, int? SourceDefinitionId, string? SourceName,
    string? SourceProjectId, string? SourceProjectName, string? Branch);
public record ProjectPipelinesDto(List<BuildPipelineDto> Builds, List<ReleasePipelineDto> Releases, string? BuildError,
    string? ReleaseError);

// ---------- Agentes ----------
public record AgentPoolDto(OrgRef Org, int Id, string Name, bool IsHosted, List<AgentDto> Agents,
    List<JobRequestDto> Jobs);
public record AgentDto(int Id, string Name, string Status, bool Enabled, string? Version, string? OsDescription,
    JobRequestDto? CurrentJob, DateTime? LastJobFinished, string? LastJobResult);
public record JobRequestDto(long RequestId, string? PlanType, string? DefinitionName, string? OwnerName,
    string? Url, string? AgentName, DateTime? QueueTime, DateTime? AssignTime, DateTime? FinishTime,
    string? Result, string State, string? ProjectId = null, int? BuildId = null);

// ---------- Ejecuciones ----------
public record RunDto(OrgRef Org, string? ProjectId, string ProjectName, int Id, string BuildNumber, int DefinitionId,
    string DefinitionName, string Status, string? Result, DateTime? QueueTime, DateTime? StartTime,
    DateTime? FinishTime, string? SourceBranch, string? RequestedFor, string? Reason, string Url,
    string Kind = "build", int? ReleaseId = null, int? EnvironmentId = null, string? EnvironmentName = null);

// ---------- Detalle de una ejecución (timeline + logs) ----------
public record RunDetailsDto(RunDto Run, List<TimelineNodeDto> Stages, int TotalSteps, int CompletedSteps,
    List<StepFocusDto> Current, List<StepFocusDto> Failures, List<IssueDto> BuildIssues);
public record TimelineNodeDto(string Id, string Type, string Name, string State, string? Result,
    DateTime? StartTime, DateTime? FinishTime, int? LogId, int ErrorCount, int WarningCount, string? WorkerName,
    List<IssueDto> Issues, List<TimelineNodeDto> Children, string? LogKey = null);
public record IssueDto(string Type, string Message);
/// <summary>Paso destacado (en curso o fallido) con la cola de su log. Path = "Stage › Job".</summary>
public record StepFocusDto(string Path, TimelineNodeDto Step, LogTailDto? Log, string? LogNote);
public record LogTailDto(int LogId, int TotalLines, int StartLine, List<string> Lines);

// ---------- Analíticas ----------
public record AnalyticsDto(
    int Days, int Total, int Succeeded, int Failed, int PartiallySucceeded, int Canceled, double SuccessRate,
    double AvgDurationMinutes, double AvgQueueMinutes,
    List<OrgStatDto> ByOrg, List<DayStatDto> ByDay,
    int[][] HourHeatmap, int[][] HourHeatmapFailed,
    List<PipelineStatDto> TopFailing, List<PipelineStatDto> CurrentlyBroken,
    List<PipelineStatDto> MostActive, List<PipelineStatDto> Slowest, List<ProjectStatDto> ByProject,
    List<RunDto> RecentFailures, List<OrgError> Errors);
public record OrgStatDto(OrgRef Org, int Total, int Succeeded, int Failed, double SuccessRate);
public record ProjectStatDto(OrgRef Org, string? ProjectId, string ProjectName, int Total, int Succeeded, int Failed, double SuccessRate);
public record DayStatDto(string Date, int Succeeded, int Failed, int Other, double AvgDurationMinutes, double AvgQueueMinutes);
public record PipelineStatDto(OrgRef Org, string? ProjectId, string ProjectName, int DefinitionId, string DefinitionName,
    int Runs, int Failed, double FailureRate, double AvgDurationMinutes, double AvgQueueMinutes, string? LastResult,
    DateTime? LastRun, string? LastUrl, string? LastRequestedFor, int? LastBuildId = null,
    string Kind = "build", int? LastReleaseId = null, int? LastEnvironmentId = null);

// ---------- Administradores de proyecto ----------
public record ProjectAdminDto(string DisplayName, string? Email, string? PrincipalName, string Kind, string? ViaGroup);

// ---------- Usuarios ----------
public record DevOpsUserDto(OrgRef Org, string Id, string DisplayName, string? Email, string? PrincipalName,
    string? Origin, string? AccessLevel, string? LicenseStatus, DateTime? LastAccessedDate, DateTime? DateCreated,
    string? Descriptor);
public record UserDetailDto(DevOpsUserDto User, List<ProjectAccessDto> Projects, List<GroupDto> OrgGroups,
    List<string> Warnings);
public record ProjectAccessDto(string? ProjectId, string ProjectName, string? EntitlementGroup,
    string? AssignmentSource, List<GroupDto> Groups);
public record GroupDto(string Descriptor, string DisplayName, string? PrincipalName, string? Description,
    bool Direct, string? ViaGroup);

// ---------- Overview ----------
public record OverviewDto(List<OrgOverviewDto> Orgs);
public record OrgOverviewDto(OrgRef Org, bool Ok, string? Error, int Projects, int AgentsOnline, int AgentsOffline,
    int AgentsBusy, int RunningJobs, int QueuedJobs, DateTime? PatExpiresAt);

// ---------- Gestión de accesos (escritura) ----------
public record AccessGroupDto(string Descriptor, string Name, string? Description);
public record AccessProjectGroupsDto(string ProjectId, string ProjectName, List<AccessGroupDto> Groups, string? Error);
public record AccessSubjectDto(string? Descriptor, string Name, string? Email, string Kind, string? Origin);

public record AccessTarget(string ProjectId, string ProjectName, string GroupDescriptor, string GroupName);
public record AccessPlanRequest(string Action, List<string> Subjects, List<AccessTarget> Targets);
/// <summary>Status: ok | notInOrg (se puede invitar) | notFound | ambiguous</summary>
public record PlanSubjectDto(string Input, string? Descriptor, string Name, string? Email, string Kind, string Status, string? Note);
/// <summary>State: member | add | invite | remove | notMember | error</summary>
public record PlanCellDto(int Subject, int Target, string State);
public record AccessPlanDto(string Action, List<PlanSubjectDto> Subjects, List<AccessTarget> Targets, List<PlanCellDto> Cells,
    List<string> Warnings);

public record AccessApplyOp(string Action, string? SubjectDescriptor, string SubjectName, string? InviteEmail,
    string ProjectName, string GroupDescriptor, string GroupName);
public record AccessApplyRequest(Guid? BatchId, string Kind, string? License, List<AccessApplyOp> Ops);
/// <summary>Status: done | already | error</summary>
public record AccessOpResultDto(int Index, string Status, string? Error, string? SubjectDescriptor);
public record AccessApplyResultDto(Guid BatchId, List<AccessOpResultDto> Results);

public record AccessOpDto(string Action, string SubjectName, string ProjectName, string GroupName, string Status,
    string? Error, bool Invited);
public record AccessBatchDto(Guid Id, Guid OrgId, string OrgName, string Kind, DateTime CreatedAt, DateTime? UndoneAt,
    Guid? UndoOfBatchId, int Done, int Already, int Failed, List<AccessOpDto> Operations);

public record SubjectGroupDto(string GroupDescriptor, string GroupName, string? ProjectId, string ProjectName, string? Description);

// ---------- Lanzar / cancelar ejecuciones ----------
public record QueueVariableDto(string Name, string? Value, bool IsSecret);
/// <summary>Parámetro de plantilla YAML (sólo tipos escalares: string, number, boolean).</summary>
public record QueueParameterDto(string Name, string? DisplayName, string Type, string? Default, List<string> Values);
public record QueueInfoDto(int DefinitionId, string Name, string Kind, string? RepositoryName, string? RepositoryType,
    string? DefaultBranch, List<string> Branches, List<QueueVariableDto> Variables, List<QueueParameterDto> Parameters,
    List<string> ComplexParameters, string? QueueStatus, List<string> Warnings);
public record QueueRunRequest(string? Branch, Dictionary<string, string>? Variables, Dictionary<string, string>? Parameters);
public record QueueResultDto(int BuildId, string? BuildNumber, string? Url);

// ---- Lanzar / desplegar / cancelar Releases clásicas ----
/// <summary>Entorno de la definición. Trigger: release (al crear la release), after (tras otro entorno), manual.</summary>
public record ReleaseLaunchEnvDto(int Id, string Name, int Rank, string Trigger, List<string> After);
public record ReleaseArtifactVersionDto(string Id, string Name, string? Branch);
public record ReleaseLaunchArtifactDto(string Alias, string Type, bool IsPrimary, string? SourceName,
    ReleaseArtifactVersionDto? DefaultVersion, List<ReleaseArtifactVersionDto> Versions, string? Error);
public record ReleaseInstanceEnvDto(int Id, int DefinitionEnvironmentId, string Name, string Status);
public record ReleaseInstanceDto(int Id, string Name, DateTime? CreatedOn, string? CreatedBy, List<ReleaseInstanceEnvDto> Environments);
public record ReleaseLaunchInfoDto(int DefinitionId, string Name, List<ReleaseLaunchEnvDto> Environments,
    List<ReleaseLaunchArtifactDto> Artifacts, List<QueueVariableDto> Variables, List<ReleaseInstanceDto> Recent, List<string> Warnings);
/// <summary>Artifacts: alias → id de la versión (vacío = versión por defecto). DeployEnvironments: ids de entorno de la definición.</summary>
public record ReleaseCreateRequest(string? Description, Dictionary<string, string>? Artifacts, Dictionary<string, string>? Variables,
    List<int>? DeployEnvironments);
public record ReleaseCreateResultDto(int ReleaseId, string? Name, string? Url, int? EnvironmentId, List<string> Warnings);
public record ReleaseDeployRequest(string? Comment);
