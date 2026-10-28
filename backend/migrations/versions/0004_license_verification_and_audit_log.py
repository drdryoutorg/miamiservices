"""license verification and audit log

Revision ID: 0004
Revises: 0003
Create Date: 2026-10-28 15:33:13.574069
"""
from alembic import op
import sqlalchemy as sa


revision = '0004'
down_revision = '0003'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table('audit_log',
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('actor', sa.String(length=120), nullable=False),
    sa.Column('action', sa.String(length=40), nullable=False),
    sa.Column('technician_id', sa.Integer(), nullable=True),
    sa.Column('detail', sa.Text(), nullable=False),
    sa.ForeignKeyConstraint(['technician_id'], ['technicians.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index(op.f('ix_audit_log_technician_id'), 'audit_log', ['technician_id'], unique=False)
    op.add_column('licenses', sa.Column('verified_at', sa.DateTime(timezone=True), nullable=True))
    op.add_column('licenses', sa.Column('verified_by', sa.String(length=120), nullable=True))
    op.add_column('users', sa.Column('role', sa.String(length=20), server_default='dispatcher', nullable=False))

    # Licenses already on record were typed in freely, so they have to be brought to the
    # shape the new rules expect before 'number' can be made unique.
    bind = op.get_bind()

    # 1. Store the class code on its own ("EC (Certified Electrical Contractor)" -> "EC"),
    #    which is what the board now shows and what the edit form's list is keyed by.
    bind.execute(sa.text(
        "UPDATE licenses SET license_type = upper(split_part(btrim(license_type), ' ', 1))"
    ))
    # 2. Same spacing rules as the form applies from now on.
    bind.execute(sa.text(
        r"UPDATE licenses SET number = upper(regexp_replace(number, '[\s-]', '', 'g'))"
    ))

    # 3. A renewal used to be entered as a second row with the same number and a later
    #    expiry date. Keep the newest of those and drop the superseded copies, noting each
    #    one in the history so the change isn't silent.
    superseded = bind.execute(sa.text("""
        SELECT l.id, l.technician_id, l.trade, l.license_type, l.number, l.expires_on
        FROM licenses l
        WHERE EXISTS (
            SELECT 1 FROM licenses k
            WHERE k.number = l.number AND k.technician_id = l.technician_id
              AND (k.expires_on, k.id) > (l.expires_on, l.id)
        )
        ORDER BY l.id
    """)).mappings().all()
    for row in superseded:
        bind.execute(sa.text(
            "INSERT INTO audit_log (at, actor, action, technician_id, detail)"
            " VALUES (now(), 'system (upgrade)', 'license_removed', :tech, :detail)"
        ), {"tech": row["technician_id"],
            "detail": f"Removed the older copy of {row['license_type']} {row['number']}"
                      f" (expired {row['expires_on'].isoformat()}); the renewal is kept."})
        bind.execute(sa.text("DELETE FROM licenses WHERE id = :id"), {"id": row["id"]})

    # 4. The same number on two different people is the thing this release is meant to stop,
    #    and it isn't ours to decide who keeps it. Say which ones, rather than fail on the index.
    clashes = bind.execute(sa.text("""
        SELECT l.number, string_agg(DISTINCT t.name, ', ' ORDER BY t.name) AS names
        FROM licenses l JOIN technicians t ON t.id = l.technician_id
        GROUP BY l.number HAVING count(DISTINCT l.technician_id) > 1
    """)).mappings().all()
    if clashes:
        listed = "; ".join(f"{c['number']} is on {c['names']}" for c in clashes)
        raise RuntimeError(
            "Cannot finish the upgrade: one license number is on more than one technician "
            f"({listed}). Check each on myfloridalicense.com, remove it from whoever it does "
            "not belong to in the Technicians tab, then deploy again."
        )

    op.create_unique_constraint('uq_licenses_number', 'licenses', ['number'])

    # 5. A single login can only be the owner's, so it keeps the power it had before this
    #    release. With more than one we can't tell, so they stay dispatchers until someone
    #    runs: python -m app.cli set-role --email <owner> --role owner
    only_user = bind.execute(sa.text("SELECT email FROM users")).scalars().all()
    if len(only_user) == 1:
        bind.execute(sa.text("UPDATE users SET role = 'owner'"))
        print(f"0004: {only_user[0]} is the only login, so it is now the owner (can verify licenses).")
    elif only_user:
        print("0004: more than one login exists, so none was made the owner. Nobody can verify "
              "licenses, and licensed-trade jobs cannot be assigned, until you run:\n"
              "  docker compose exec api python -m app.cli set-role --email <owner-email> --role owner")


def downgrade():
    op.drop_column('users', 'role')
    op.drop_constraint('uq_licenses_number', 'licenses', type_='unique')
    op.drop_column('licenses', 'verified_by')
    op.drop_column('licenses', 'verified_at')
    op.drop_index(op.f('ix_audit_log_technician_id'), table_name='audit_log')
    op.drop_table('audit_log')
