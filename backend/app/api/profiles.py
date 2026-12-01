from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, File, Response, UploadFile
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.common import owned
from app.core.database import DB
from app.core.errors import commit
from app.core.security import CurrentUser
from app.models import ContextProfile, Monitor
from app.schemas import CVUpload, Items, Profile, ProfileCreate, ProfilePatch
from app.services.pdf_extractor import extract_pdf

router = APIRouter(prefix="/profiles", tags=["profiles"])


def count_monitors(profile_id):
    return select(func.count()).where(Monitor.context_profile_id == profile_id, Monitor.user_id == ContextProfile.user_id)


def view(profile: ContextProfile, monitor_count: int) -> Profile:
    extracted = profile.extracted_text
    return Profile(
        id=profile.id, name=profile.name, summary=profile.summary, has_cv=profile.cv_filename is not None,
        cv_filename=profile.cv_filename, extracted_text_preview=extracted[:4000] if extracted is not None else None,
        extracted_char_count=len(extracted or ""), monitor_count=monitor_count,
        created_at=profile.created_at, updated_at=profile.updated_at,
    )


def profile_view(db: Session, profile: ContextProfile) -> Profile:
    count = db.scalar(select(func.count()).where(
        Monitor.context_profile_id == profile.id, Monitor.user_id == profile.user_id,
    ))
    return view(profile, count or 0)


@router.get("")
def list_profiles(db: DB, user: CurrentUser) -> Items[Profile]:
    profiles = db.execute(
        select(ContextProfile, count_monitors(ContextProfile.id).scalar_subquery())
        .where(ContextProfile.user_id == user.id)
        .order_by(ContextProfile.created_at.desc(), ContextProfile.id.desc())
    )
    return Items(items=[view(profile, count) for profile, count in profiles])


@router.post("", status_code=201)
def create_profile(payload: ProfileCreate, db: DB, user: CurrentUser) -> Profile:
    profile = ContextProfile(user_id=user.id, **payload.model_dump())
    db.add(profile)
    commit(db)
    return view(profile, 0)


@router.get("/{profile_id}")
def get_profile(profile_id: UUID, db: DB, user: CurrentUser) -> Profile:
    return profile_view(db, owned(db, ContextProfile, profile_id, user.id))


@router.patch("/{profile_id}")
def patch_profile(profile_id: UUID, payload: ProfilePatch, db: DB, user: CurrentUser) -> Profile:
    profile = owned(db, ContextProfile, profile_id, user.id)
    for key, value in payload.model_dump(exclude_unset=True).items():
        setattr(profile, key, value)
    commit(db)
    return profile_view(db, profile)


@router.delete("/{profile_id}", status_code=204)
def delete_profile(profile_id: UUID, db: DB, user: CurrentUser) -> Response:
    db.delete(owned(db, ContextProfile, profile_id, user.id))
    commit(db)
    return Response(status_code=204)


@router.put("/{profile_id}/cv")
def upload_cv(profile_id: UUID, db: DB, user: CurrentUser, file: Annotated[UploadFile, File()]) -> CVUpload:
    profile = owned(db, ContextProfile, profile_id, user.id)
    pdf = extract_pdf(file)
    profile.cv_filename = pdf.filename
    profile.cv_sha256 = pdf.sha256
    profile.extracted_text = pdf.text
    commit(db)
    return CVUpload(profile=profile_view(db, profile), extracted_text_preview=pdf.text[:4000])


@router.delete("/{profile_id}/cv")
def delete_cv(profile_id: UUID, db: DB, user: CurrentUser) -> Profile:
    profile = owned(db, ContextProfile, profile_id, user.id)
    profile.cv_filename = profile.cv_sha256 = profile.extracted_text = None
    commit(db)
    return profile_view(db, profile)
