"""pro subscriptions

Revision ID: dfb54171eb28
Revises: f05674a3a685
Create Date: 2026-12-06 10:20:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
import app.models


revision: str = 'dfb54171eb28'
down_revision: Union[str, None] = 'f05674a3a685'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table('subscriptions',
    sa.Column('user_id', sa.String(length=40), nullable=False),
    sa.Column('razorpay_subscription_id', sa.String(length=64), nullable=True),
    sa.Column('status', sa.String(length=20), nullable=False),
    sa.Column('paid_until', app.models.UTCDateTime(timezone=True), nullable=True),
    sa.Column('cancel_at_period_end', sa.Boolean(), server_default=sa.false(), nullable=False),
    sa.Column('comp_reason', sa.String(length=40), nullable=False),
    sa.Column('comp_until', app.models.UTCDateTime(timezone=True), nullable=True),
    sa.Column('created_at', app.models.UTCDateTime(timezone=True), nullable=False),
    sa.Column('updated_at', app.models.UTCDateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['user_id'], ['users.user_id'], name=op.f('fk_subscriptions_user_id_users'), ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('user_id', name=op.f('pk_subscriptions')),
    sa.UniqueConstraint('razorpay_subscription_id', name=op.f('uq_subscriptions_razorpay_subscription_id'))
    )
    op.create_table('payments',
    sa.Column('payment_id', sa.String(length=64), nullable=False),
    sa.Column('user_id', sa.String(length=40), nullable=True),
    sa.Column('razorpay_subscription_id', sa.String(length=64), nullable=False),
    sa.Column('amount', sa.Integer(), nullable=False),
    sa.Column('currency', sa.String(length=3), nullable=False),
    sa.Column('created_at', app.models.UTCDateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['user_id'], ['users.user_id'], name=op.f('fk_payments_user_id_users'), ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('payment_id', name=op.f('pk_payments'))
    )
    with op.batch_alter_table('payments', schema=None) as batch_op:
        batch_op.create_index(batch_op.f('ix_payments_created_at'), ['created_at'], unique=False)
        batch_op.create_index(batch_op.f('ix_payments_user_id'), ['user_id'], unique=False)
    op.create_table('billing_events',
    sa.Column('event_id', sa.String(length=64), nullable=False),
    sa.Column('event', sa.String(length=60), nullable=False),
    sa.Column('received_at', app.models.UTCDateTime(timezone=True), nullable=False),
    sa.PrimaryKeyConstraint('event_id', name=op.f('pk_billing_events'))
    )

    # Everyone who signed up before plans existed keeps Pro for free as an early supporter.
    op.execute(
        "INSERT INTO subscriptions (user_id, status, cancel_at_period_end, comp_reason, created_at, updated_at) "
        "SELECT user_id, 'none', false, 'early_supporter', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP FROM users"
    )


def downgrade() -> None:
    op.drop_table('billing_events')
    with op.batch_alter_table('payments', schema=None) as batch_op:
        batch_op.drop_index(batch_op.f('ix_payments_user_id'))
        batch_op.drop_index(batch_op.f('ix_payments_created_at'))
    op.drop_table('payments')
    op.drop_table('subscriptions')
