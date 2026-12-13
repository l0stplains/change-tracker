from datetime import datetime
from typing import Annotated, Generic, Literal, TypeVar
from uuid import UUID

from pydantic import BaseModel, BeforeValidator, ConfigDict, EmailStr, Field, StrictBool, model_validator

Interval = Literal[15, 60, 360, 1440]
FetchMode = Literal["auto", "http", "browser"]
RunStatus = Literal["queued", "running", "unchanged", "baseline", "changed", "failed"]
LLMStatus = Literal["pending", "succeeded", "failed"]
Verdict = Literal["priority", "low_relevance", "info"]
Channel = Literal["in_app", "email", "webhook"]
ExternalChannel = Literal["email", "webhook"]
Email = Annotated[EmailStr, BeforeValidator(lambda value: value.strip().lower() if isinstance(value, str) else value)]
ProfileName = Annotated[str, Field(min_length=1, max_length=120)]
DisplayName = Annotated[str, Field(min_length=1, max_length=160)]
PREFERENCE_PROMPT_MAX_LENGTH = 5000
PreferencePrompt = Annotated[str, Field(max_length=PREFERENCE_PROMPT_MAX_LENGTH)]
PriceTier = Literal["normal", "promo"]
DemoTarget = Literal["jobs", "product"]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=False)


class Patch(Input):
    @model_validator(mode="after")
    def reject_null(self):
        for field in self.model_fields_set - {"context_profile_id", "css_selector", "webhook_url"}:
            if getattr(self, field) is None:
                raise ValueError(f"{field} cannot be null.")
        return self


class Resource(BaseModel):
    model_config = ConfigDict(from_attributes=True)


T = TypeVar("T")


class Items(BaseModel, Generic[T]):
    items: list[T]


class Page(Items[T], Generic[T]):
    next_cursor: str | None


class Health(BaseModel):
    status: Literal["ok"] = "ok"
    database: Literal["ok"] = "ok"


class Login(Input):
    email: Email
    password: str = Field(max_length=128)


class Register(Login):
    password: str = Field(min_length=10, max_length=128)


class UserView(Resource):
    id: UUID
    email: EmailStr


class Me(UserView):
    created_at: datetime


class Token(BaseModel):
    user: UserView
    access_token: str
    token_type: Literal["bearer"] = "bearer"
    expires_in: int


class ProfileCreate(Input):
    name: ProfileName
    summary: str = ""


class ProfilePatch(Patch):
    name: ProfileName | None = None
    summary: str | None = None


class Profile(Resource):
    id: UUID
    name: str
    summary: str
    has_cv: bool
    cv_filename: str | None
    extracted_text_preview: str | None
    extracted_char_count: int
    monitor_count: int
    created_at: datetime
    updated_at: datetime


class CVUpload(BaseModel):
    profile: Profile
    extracted_text_preview: str


class MonitorCreate(Input):
    url: str
    display_name: DisplayName
    preference_prompt: PreferencePrompt
    interval_minutes: Interval
    context_profile_id: UUID | None = None
    fetch_mode: FetchMode = "auto"
    css_selector: str | None = None


class MonitorPatch(Patch):
    url: str | None = None
    display_name: DisplayName | None = None
    preference_prompt: PreferencePrompt | None = None
    interval_minutes: Interval | None = None
    context_profile_id: UUID | None = None
    fetch_mode: FetchMode | None = None
    css_selector: str | None = None


class Monitor(Resource):
    id: UUID
    url: str
    display_name: str
    preference_prompt: str
    interval_minutes: Interval
    context_profile_id: UUID | None
    context_profile_name: str | None
    fetch_mode: FetchMode
    css_selector: str | None
    is_active: bool
    next_check_at: datetime
    last_checked_at: datetime | None
    last_run_status: RunStatus | None
    last_error_message: str | None
    latest_snapshot_id: UUID | None = None
    latest_snapshot_chars: int | None = None
    created_at: datetime
    updated_at: datetime


class Empty(Input):
    pass


class QueuedRun(BaseModel):
    run_id: UUID
    status: Literal["queued"] = "queued"


class Run(Resource):
    id: UUID
    status: RunStatus
    triggered_by: Literal["schedule", "manual", "retry"]
    started_at: datetime | None
    finished_at: datetime | None
    error_code: str | None
    error_message: str | None
    http_status: int | None
    snapshot_id: UUID | None
    change_event_id: UUID | None
    created_at: datetime


class SnapshotContent(Resource):
    id: UUID
    monitor_id: UUID
    version: int
    fetched_at: datetime
    content_text: str
    content_chars: int


class ChangeSnapshot(Resource):
    id: UUID
    version: int
    content: str
    fetched_at: datetime


class SnapshotSummary(Resource):
    id: UUID
    version: int
    content_sha256: str
    fetched_at: datetime


class Quote(Resource):
    quote: str
    source_excerpt: str


class ChangeSummary(Resource):
    id: UUID
    monitor_id: UUID
    monitor_name: str
    new_snapshot_id: UUID
    verdict: Verdict | None
    relevance_score: float | None
    headline: str | None
    summary: str | None
    supporting_quotes: list[Quote]
    llm_status: LLMStatus
    is_read: bool
    created_at: datetime


class ChangeDetail(ChangeSummary):
    monitor_url: str
    reasoning: str | None
    llm_error: str | None
    diff_unified: str
    old_snapshot: ChangeSnapshot | None
    new_snapshot: ChangeSnapshot


class ReadPatch(Input):
    is_read: StrictBool


class ReadResult(ReadPatch, Resource):
    id: UUID


class MarkAllRead(Input):
    monitor_id: UUID | None = None


class UpdatedCount(BaseModel):
    updated_count: int


class AnalysisRetry(BaseModel):
    run_id: UUID
    change_event_id: UUID
    llm_status: Literal["pending"] = "pending"


class Notification(Resource):
    id: UUID
    change_event_id: UUID
    channel: Channel
    status: Literal["pending", "sent", "failed"]
    is_read: bool
    error: str | None
    sent_at: datetime | None
    created_at: datetime


class UnreadCount(BaseModel):
    count: int


class NotificationSettings(Input):
    email_enabled: StrictBool = False
    webhook_url: str | None = None
    email_provider_configured: bool


class NotificationSettingsPatch(Patch):
    email_enabled: StrictBool | None = None
    webhook_url: str | None = None


class TestNotification(Input):
    channel: ExternalChannel


class QueuedNotification(BaseModel):
    status: Literal["queued"] = "queued"


class JobsState(Resource):
    show_swe_role: StrictBool = False
    show_senior_role: StrictBool = False
    close_junior_role: StrictBool = False


class ProductState(Resource):
    price_tier: PriceTier = "normal"
    in_stock: StrictBool = True


class DemoUpdate(Input):
    preset: Literal["baseline", "updated", "promo"] | None = None
    toggles: dict[str, object] | None = None

    @model_validator(mode="after")
    def require_one_operation(self):
        if (self.preset is None) == (self.toggles is None):
            raise ValueError("Provide either preset or toggles.")
        return self


class DemoToggleResult(BaseModel):
    state: JobsState | ProductState


class DemoState(DemoToggleResult):
    target: DemoTarget
    url: str
    plain_text_preview: str
    updated_at: datetime
    demo_enabled: bool
