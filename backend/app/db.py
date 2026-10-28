"""Database engine and session factory.

The pool is deliberately small: one uvicorn process serves the pilot, and the
server allows 50 connections (deploy/postgres.conf), so there is room to spare for
psql and the nightly backup.

The timeouts are the app's safety net. A query that runs away, or a request that
leaves a transaction open, would otherwise hold a connection and its locks until
someone noticed. They are set with `-c` options, which PostgreSQL applies to the
connections this engine opens and nothing else: pg_dump and Alembic migrations
open their own connections and are never cut short by them.
"""

from sqlalchemy import create_engine
from sqlalchemy.orm import DeclarativeBase, sessionmaker

from .config import settings

_SESSION_OPTIONS = " ".join((
    f"-c statement_timeout={settings.db_statement_timeout_ms}",
    f"-c lock_timeout={settings.db_lock_timeout_ms}",
    f"-c idle_in_transaction_session_timeout={settings.db_idle_transaction_timeout_ms}",
))

engine = create_engine(
    settings.database_url,
    pool_pre_ping=True,       # replace a connection the database closed, instead of failing the request
    pool_size=settings.db_pool_size,
    max_overflow=settings.db_max_overflow,
    pool_recycle=1800,        # never hand out a connection that has been idle for half an hour
    pool_timeout=10,          # under a burst, fail fast rather than queue requests indefinitely
    connect_args={
        "application_name": "miami-rescue-api",  # names the connections in pg_stat_activity
        "connect_timeout": 5,
        # Notice a database that went away (droplet reboot) instead of waiting on a dead socket.
        "keepalives": 1,
        "keepalives_idle": 30,
        "keepalives_interval": 10,
        "keepalives_count": 3,
        "options": _SESSION_OPTIONS,
    },
)
SessionLocal = sessionmaker(engine, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
