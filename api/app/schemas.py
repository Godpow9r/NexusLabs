"""Request bodies. Unknown fields are rejected."""


from __future__ import annotations

import re

from pydantic import BaseModel, ConfigDict, Field, field_validator

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
PASSWORD_MIN = 12


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class EmailField(StrictModel):
    email: str = Field(min_length=3, max_length=254)

    @field_validator("email")
    @classmethod
    def _email_looks_valid(cls, value: str) -> str:
        value = value.strip().lower()
        if not EMAIL_RE.match(value):
            raise ValueError("Enter a valid email address.")
        return value


class PasswordField(StrictModel):
    password: str = Field(min_length=1, max_length=200)


class LoginIn(EmailField):
    password: str = Field(min_length=1, max_length=200)


class ChangePasswordIn(StrictModel):
    currentPassword: str = Field(min_length=1, max_length=200)
    newPassword: str = Field(min_length=PASSWORD_MIN, max_length=200)


class AcceptInviteIn(PasswordField):
    token: str = Field(min_length=10, max_length=200)
    displayName: str = Field(min_length=2, max_length=80)


class InviteIn(EmailField):
    role: str = Field(default="developer", pattern="^(developer|owner)$")


class EnrollmentIn(StrictModel):
    device_id: str | None = Field(default=None, alias="deviceId", max_length=64)
    display_name: str | None = Field(default=None, alias="displayName", max_length=80)
    platform: str | None = Field(default=None, alias="platform", max_length=40)
    owner_id: str | None = Field(default=None, alias="ownerId", max_length=64)

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, populate_by_name=True)


class DeviceRegisterIn(StrictModel):
    enrollment_token: str = Field(alias="enrollmentToken", min_length=10, max_length=200)
    display_name: str | None = Field(default=None, alias="displayName", max_length=80)
    platform: str = Field(default="Windows", max_length=40)
    app_version: str | None = Field(default=None, alias="appVersion", max_length=40)

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, populate_by_name=True)


class ViewRequestIn(StrictModel):
    note: str | None = Field(default=None, max_length=280)
    minutes: int = Field(default=10, ge=5, le=30)


class ViewDecisionIn(StrictModel):
    decision: str = Field(pattern="^(approve|deny)$")


class RegisteredServerIn(StrictModel):
    project_name: str = Field(alias="projectName", min_length=1, max_length=80)
    port: int = Field(ge=1, le=65535)
    start_path: str | None = Field(default=None, alias="startPath", max_length=200)
    device_id: str | None = Field(default=None, alias="deviceId", max_length=64)
    project_id: str | None = Field(default=None, alias="projectId", max_length=64)

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, populate_by_name=True)


class PreviewAuthorizeIn(StrictModel):
    preview_id: str = Field(alias="previewId", min_length=1, max_length=64)
    access_token: str = Field(alias="accessToken", min_length=1, max_length=200)

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, populate_by_name=True)


class PreviewCreateIn(StrictModel):
    registered_server_id: str = Field(alias="registeredServerId", min_length=1, max_length=64)
    publisher_device_id: str = Field(alias="publisherDeviceId", min_length=1, max_length=64)

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, populate_by_name=True)


# ----------------------------------------------------------------- product schemas

class ProjectCreateIn(StrictModel):
    name: str = Field(min_length=1, max_length=80)
    vision: str = Field(min_length=1, max_length=2000)
    description: str = Field(default="", max_length=2000)
    collaborators: list[str] = Field(default=[])


class ProjectStatusIn(StrictModel):
    status: str = Field(pattern="^(active|paused|completed)$")


class ProjectFolderIn(StrictModel):
    device_id: str = Field(default=None, alias="deviceId", min_length=1, max_length=64)
    local_path: str = Field(default=None, alias="localPath", min_length=1, max_length=500)

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, populate_by_name=True)


class ConversationCreateIn(StrictModel):
    title: str = Field(min_length=1, max_length=120)
    visibility: str = Field(pattern="^(private|shared)$")
    project_id: str | None = Field(default=None, alias="projectId", max_length=64)
    members: list[str] = Field(default=[])

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, populate_by_name=True)


class MessageIn(StrictModel):
    body: str | None = Field(default=None, max_length=4000)
    parent_id: str | None = Field(default=None, alias="parentId", max_length=64)

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, populate_by_name=True)


class HandoffCreateIn(StrictModel):
    title: str = Field(min_length=1, max_length=120)
    completed_work: str = Field(default="", alias="completedWork")
    outstanding_work: str = Field(default="", alias="outstandingWork")
    blockers: str = Field(default="", max_length=4000)
    next_steps: str = Field(default="", alias="nextSteps", max_length=4000)

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, populate_by_name=True)


class HandoffAdvanceIn(StrictModel):
    action: str = Field(pattern="^(receive|complete)$")


class FeedbackCreateIn(StrictModel):
    message: str = Field(min_length=1, max_length=2000)


class DecisionCreateIn(StrictModel):
    title: str = Field(min_length=1, max_length=120)
    content: str = Field(default="", max_length=5000)

class CopilotAskIn(StrictModel):
    question: str = Field(min_length=1, max_length=2000)
    conversation_id: str | None = Field(default=None, alias="conversationId", max_length=64)
    project_id: str | None = Field(default=None, alias="projectId", max_length=64)

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, populate_by_name=True)

class ProjectMemberAddIn(StrictModel):
    userIds: list[str] = Field(default=[])
