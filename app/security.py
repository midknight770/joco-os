import jwt
from datetime import datetime, timedelta
from typing import Optional, List
from fastapi import HTTPException, Security, status, Depends
from fastapi.security import APIKeyHeader, HTTPBearer, HTTPAuthorizationCredentials
from pydantic import BaseModel
from app.config import settings

api_key_header = APIKeyHeader(name="X-API-Key", auto_error=False)
bearer_scheme = HTTPBearer(auto_error=False)

class TokenPayload(BaseModel):
    sub: str
    role: str
    exp: datetime

class SecurityUser(BaseModel):
    username: str
    role: str
    auth_type: str

def create_access_token(username: str, role: str, expires_delta: Optional[timedelta] = None) -> str:
    """Generates a secure JWT access token with defensive fallbacks."""
    expire_hours = getattr(settings, "ACCESS_TOKEN_EXPIRE_HOURS", 12)
    secret_key = getattr(settings, "JWT_SECRET_KEY", None)
    algorithm = getattr(settings, "JWT_ALGORITHM", "HS256")
    if not secret_key:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="JWT_SECRET_KEY is not configured")

    expire = datetime.utcnow() + (expires_delta or timedelta(hours=expire_hours))
    to_encode = {"sub": username, "role": role, "exp": expire}
    return jwt.encode(to_encode, secret_key, algorithm=algorithm)

async def get_current_user(
    api_key: Optional[str] = Security(api_key_header),
    bearer: Optional[HTTPAuthorizationCredentials] = Security(bearer_scheme)
) -> SecurityUser:
    master_key = getattr(settings, "MASTER_API_KEY", None)
    relay_key = getattr(settings, "FIELD_RELAY_API_KEY", None)
    secret_key = getattr(settings, "JWT_SECRET_KEY", None)
    algorithm = getattr(settings, "JWT_ALGORITHM", "HS256")
    require_auth = getattr(settings, "REQUIRE_AUTH_IN_DEV", False)

    # 1. API Key Check
    if api_key:
        if master_key and api_key == master_key:
            return SecurityUser(username="master_service", role="admin", auth_type="api_key")
        elif relay_key and api_key == relay_key:
            return SecurityUser(username="relay_service", role="associate", auth_type="api_key")
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid API Key")

    # 2. JWT Bearer Check
    if bearer:
        if not secret_key:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="JWT_SECRET_KEY is not configured")
        try:
            payload = jwt.decode(bearer.credentials, secret_key, algorithms=[algorithm])
            return SecurityUser(username=payload["sub"], role=payload.get("role", "associate"), auth_type="jwt")
        except jwt.ExpiredSignatureError:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Token expired")
        except jwt.InvalidTokenError:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token")

    if not require_auth:
        return SecurityUser(username="dev_admin", role="admin", auth_type="dev_bypass")

    raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Authentication required")

def require_role(allowed_roles: List[str]):
    async def role_checker(user: SecurityUser = Depends(get_current_user)):
        if user.role not in allowed_roles:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=f"Required role: {allowed_roles}")
        return user
    return role_checker