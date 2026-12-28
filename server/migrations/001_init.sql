-- Money is stored in paise, as integers.
create table users (
  id bigint generated always as identity primary key,
  email text not null unique check (email = lower(email)),
  name text not null,
  phone text not null,
  password_hash text not null,
  created_at timestamptz not null default now()
);

create table admin_users (
  id bigint generated always as identity primary key,
  email text not null unique check (email = lower(email)),
  password_hash text not null,
  created_at timestamptz not null default now()
);

-- Only hashes of the cookie values are stored.
create table sessions (
  token_hash text primary key,
  user_id bigint references users on delete cascade,
  admin_id bigint references admin_users on delete cascade,
  expires_at timestamptz not null,
  check (num_nonnulls(user_id, admin_id) = 1)
);
create index on sessions (user_id);
create index on sessions (admin_id);

-- A sign-up waits here until its emailed code is entered, so users holds verified emails only.
create table otps (
  flow_hash text primary key,
  email text not null,
  purpose text not null check (purpose in ('signup', 'reset')),
  code_hash text not null,
  signup jsonb,
  attempts int not null default 0,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index on otps (email, created_at);

create table addresses (
  id bigint generated always as identity primary key,
  user_id bigint not null references users on delete cascade,
  line1 text not null,
  line2 text not null default '',
  city text not null,
  pincode text not null,
  created_at timestamptz not null default now()
);
create index on addresses (user_id);

create table categories (
  id bigint generated always as identity primary key,
  slug text not null unique,
  title text not null,
  position int not null
);

create table products (
  id bigint generated always as identity primary key,
  category_id bigint not null references categories,
  group_name text not null,
  slug text not null unique,
  name text not null,
  description text not null default '',
  diet text not null check (diet in ('veg', 'non-veg', 'egg')),
  price int not null check (price > 0),
  stock int check (stock >= 0),            -- null: not counted
  is_available boolean not null default true,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on products (category_id);

create table carts (
  id bigint generated always as identity primary key,
  user_id bigint unique references users on delete cascade,
  token_hash text unique,
  updated_at timestamptz not null default now(),
  check (num_nonnulls(user_id, token_hash) = 1)
);
create table cart_items (
  cart_id bigint not null references carts on delete cascade,
  product_id bigint not null references products on delete cascade,
  quantity int not null check (quantity between 1 and 50),
  added_at timestamptz not null default now(),
  primary key (cart_id, product_id)
);

create table coupons (
  code text primary key check (code = upper(code)),
  percent int check (percent between 1 and 100),
  amount int check (amount > 0),
  min_subtotal int not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  check (num_nonnulls(percent, amount) = 1)
);

-- One row. Ordering starts closed: the owner opens it after checking the charges.
create table settings (
  id boolean primary key default true check (id),
  accepting_orders boolean not null default false,
  opens_at time not null default '11:00',
  closes_at time not null default '22:30',
  tax_percent numeric(5,2) not null default 5 check (tax_percent between 0 and 100),
  delivery_fee int not null default 0 check (delivery_fee >= 0),
  free_delivery_over int check (free_delivery_over > 0),
  min_order int not null default 0 check (min_order >= 0),
  pincodes text[] not null default '{}',   -- empty: any
  cod_enabled boolean not null default true
);
insert into settings default values;

create table orders (
  id bigint generated always as identity primary key,
  number text not null unique,
  user_id bigint not null references users,
  status text not null check (status in ('awaiting_payment', 'received', 'confirmed', 'processing', 'shipped', 'out_for_delivery', 'delivered', 'cancelled')),
  payment_method text not null check (payment_method in ('cod', 'razorpay')),
  payment_status text not null default 'pending' check (payment_status in ('pending', 'paid', 'failed', 'refund_due', 'refunded')),
  customer_name text not null,
  customer_phone text not null,
  customer_email text not null,
  delivery_address jsonb not null,
  notes text not null default '',
  subtotal int not null,
  discount int not null,
  coupon_code text,
  tax_percent numeric(5,2) not null,
  tax int not null,
  delivery_fee int not null,
  total int not null check (total >= 0),
  idempotency_key uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, idempotency_key)
);
create index on orders (user_id, created_at desc);
create index on orders (created_at desc);
create index on orders (status);

create table order_items (
  id bigint generated always as identity primary key,
  order_id bigint not null references orders on delete cascade,
  product_id bigint references products on delete set null,
  name text not null,
  price int not null,
  quantity int not null check (quantity > 0)
);
create index on order_items (order_id);

create table order_events (
  id bigint generated always as identity primary key,
  order_id bigint not null references orders on delete cascade,
  status text not null,
  admin_id bigint references admin_users on delete set null,
  created_at timestamptz not null default now()
);
create index on order_events (order_id);

create table payments (
  id bigint generated always as identity primary key,
  order_id bigint not null references orders on delete cascade,
  provider text not null check (provider in ('cod', 'razorpay')),
  provider_order_id text unique,
  provider_payment_id text unique,
  amount int not null,
  status text not null default 'pending' check (status in ('pending', 'paid', 'failed', 'refund_due', 'refunded')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on payments (order_id);

create table webhook_events (
  event_id text primary key,
  received_at timestamptz not null default now()
);
