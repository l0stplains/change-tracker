from datetime import datetime
from threading import Lock

from pydantic import ValidationError

from app.core.database import utc_now
from app.core.errors import APIError
from app.schemas import DemoTarget, DemoUpdate, JobsState, ProductState

DemoValues = JobsState | ProductState
PRESETS: dict[str, dict[str, DemoValues]] = {
    "jobs": {
        "baseline": JobsState(),
        "updated": JobsState(show_swe_role=True),
    },
    "product": {
        "baseline": ProductState(),
        "promo": ProductState(price_tier="promo"),
        "updated": ProductState(price_tier="promo", in_stock=False),
    },
}


def parse_target(target: str) -> DemoTarget:
    if target in ("jobs", "product"):
        return target
    raise APIError(404, "not_found", "Demo target not found.")


class DemoStore:
    def __init__(self):
        self._lock = Lock()
        self._states = {"jobs": (JobsState(), utc_now()), "product": (ProductState(), utc_now())}

    def read(self, target: DemoTarget) -> tuple[DemoValues, datetime]:
        with self._lock:
            return self._states[target]

    def update(self, target: DemoTarget, operation: DemoUpdate) -> tuple[DemoValues, datetime]:
        with self._lock:
            current, updated_at = self._states[target]
            if operation.preset is not None:
                state = PRESETS[target].get(operation.preset)
                if state is None:
                    raise APIError(422, "invalid_preset", "This preset is unavailable for the target.")
            else:
                toggles = operation.toggles or {}
                if toggles.keys() - type(current).model_fields.keys():
                    raise APIError(422, "invalid_toggles", "The target does not support one or more toggles.")
                try:
                    state = type(current).model_validate({**current.model_dump(), **toggles})
                except ValidationError as exc:
                    raise APIError(422, "invalid_toggles", "One or more toggle values are invalid.") from exc
            if state != current:
                updated_at = utc_now()
                self._states[target] = state, updated_at
            return state, updated_at

    def toggle(self, target: DemoTarget) -> DemoValues:
        with self._lock:
            current, _ = self._states[target]
            if isinstance(current, JobsState):
                state = JobsState(show_swe_role=not current.show_swe_role)
            else:
                state = ProductState(price_tier="normal" if current.price_tier == "promo" else "promo",
                                     in_stock=current.in_stock)
            self._states[target] = state, utc_now()
            return state


def demo_content(state: DemoValues) -> tuple[str, list[str]]:
    if isinstance(state, JobsState):
        status = "Ditutup" if state.close_junior_role else "Terbuka"
        rows = [f"Junior Backend Developer | {status} · remote · 0–1 tahun"]
        if state.show_swe_role:
            rows.append("Software Engineer I | Baru · backend · Python · remote · 0–1 tahun")
        if state.show_senior_role:
            rows.append("Backend Engineer | Baru · remote · wajib pengalaman kerja 3 tahun")
        return "Lowongan Kerja", rows
    price = "Rp500.000 (Promo pukul 12.00–14.00)" if state.price_tier == "promo" else "Rp750.000 (Harga normal)"
    return "Wireless Headphones WH-200", [price, "Tersedia" if state.in_stock else "Habis"]
