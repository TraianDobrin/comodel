// Database schema templates: public pages at /templates/<slug> (for people searching "database schema for X"),
// each one opens as an editable canvas. The schema is written in Comodel's code format (see public/schema-code.js).
module.exports = [
  {
    slug: "ecommerce",
    title: "E-commerce database schema",
    short: "Online store",
    description: "A PostgreSQL database schema for an online store: customers, products with variants, carts, orders, payments and reviews. ER diagram, table-by-table explanation and SQL you can copy.",
    intro: [
      "An online store needs to answer a few questions reliably: what can be bought, what did each customer order, what did they pay, and where does it ship. This schema covers that core without the extras that every store does differently.",
      "Products and their variants are split so that a T-shirt can come in sizes and colours, each with its own price and stock. Orders copy the price at the moment of purchase, so changing a price later never rewrites history.",
    ],
    tables: {
      customers: "People who can sign in and place orders. Email is unique, so it doubles as the login.",
      addresses: "Shipping and billing addresses. A customer can keep several; an order records which one it used.",
      categories: "Product categories. parent_id points at another category, so categories can nest (Clothing → T-shirts).",
      products: "What you sell, as shown on a product page: name, description, the URL slug.",
      product_variants: "What actually goes in a box: one size/colour of a product, with its own SKU, price and stock count.",
      carts: "A customer's basket before checkout. One cart per customer; items are in cart_items.",
      cart_items: "Which variant and how many. The unique index stops the same variant appearing twice in a cart.",
      orders: "A placed order: who, where it ships, its status and the total, fixed at checkout.",
      order_items: "The lines of an order. unit_price is copied from the variant, so later price changes don't alter old orders.",
      payments: "Payment attempts for an order (a card can fail and be retried). provider_ref is the id from Stripe or similar.",
      reviews: "Star ratings and text. One review per customer per product, enforced by a unique index.",
    },
    notes: [
      ["Why copy the price into order_items?", "Prices change. If an order only pointed at the product, last year's invoices would show today's prices. Copying unit_price at checkout keeps every order exactly as it was paid."],
      ["Why money is decimal, not float", "Floating-point numbers can't store 0.10 exactly, and the small errors add up across totals. decimal(10,2) stores cents exactly."],
      ["Deleting things", "Deleting a customer removes their cart and addresses (cascade), but orders use restrict: you usually need to keep orders for accounting, so the database refuses to delete a customer who has some."],
    ],
    code: `enum order_status (pending, paid, shipped, delivered, cancelled, refunded)

customers {
  id uuid pk default gen_random_uuid()
  email text not null unique
  full_name text not null
  created_at timestamptz not null default now()
}

addresses {
  id uuid pk default gen_random_uuid()
  customer_id uuid not null > customers.id on delete cascade
  line1 text not null
  line2 text
  city text not null
  postal_code text not null
  country char(2) not null
}

categories {
  id serial pk
  parent_id int > categories.id on delete set null
  name text not null
  slug text not null unique
}

products {
  id uuid pk default gen_random_uuid()
  category_id int > categories.id on delete set null
  name text not null
  slug text not null unique
  description text
  is_active boolean not null default true
  created_at timestamptz not null default now()
}

product_variants {
  id uuid pk default gen_random_uuid()
  product_id uuid not null > products.id on delete cascade
  sku text not null unique
  title text not null
  price decimal(10,2) not null
  stock int not null default 0
}

carts {
  id uuid pk default gen_random_uuid()
  customer_id uuid not null unique > customers.id on delete cascade
  updated_at timestamptz not null default now()
}

cart_items {
  id uuid pk default gen_random_uuid()
  cart_id uuid not null > carts.id on delete cascade
  variant_id uuid not null > product_variants.id on delete cascade
  quantity int not null default 1
  unique index (cart_id, variant_id)
}

orders {
  id uuid pk default gen_random_uuid()
  customer_id uuid not null > customers.id on delete restrict
  shipping_address_id uuid > addresses.id on delete set null
  status order_status not null default pending
  total decimal(10,2) not null
  placed_at timestamptz not null default now()
  index (customer_id, placed_at)
}

order_items {
  id uuid pk default gen_random_uuid()
  order_id uuid not null > orders.id on delete cascade
  variant_id uuid > product_variants.id on delete set null
  quantity int not null
  unit_price decimal(10,2) not null
}

payments {
  id uuid pk default gen_random_uuid()
  order_id uuid not null > orders.id on delete cascade
  amount decimal(10,2) not null
  provider text not null
  provider_ref text unique
  succeeded boolean not null default false
  created_at timestamptz not null default now()
}

reviews {
  id uuid pk default gen_random_uuid()
  product_id uuid not null > products.id on delete cascade
  customer_id uuid not null > customers.id on delete cascade
  rating smallint not null
  body text
  created_at timestamptz not null default now()
  unique index (product_id, customer_id)
}
`,
  },
  {
    slug: "chat-app",
    title: "Chat app database schema",
    short: "Chat / messaging",
    description: "Database schema for a chat or messaging app like Slack or WhatsApp: users, conversations, members, messages, replies, reactions and read receipts. ER diagram and PostgreSQL SQL.",
    intro: [
      "A chat app looks simple until you need direct messages and group chats in the same place, unread counts, threads and reactions. This schema treats every chat — a one-to-one DM or a group of fifty — as a conversation with members, which keeps the queries the same for both.",
      "Unread counts come from one timestamp per member (last_read_at) instead of a row per message per person, which would grow enormous.",
    ],
    tables: {
      users: "Everyone who can chat. username is unique and is what others see and mention.",
      conversations: "A DM or a group. is_group tells them apart; a name is only needed for groups.",
      conversation_members: "Who is in which conversation, their role there, and when they last read it (for unread counts).",
      messages: "Every message, in order. parent_id makes a message a reply in a thread; edited_at and deleted_at keep edits and deletions visible as such.",
      attachments: "Files on a message: where the file is stored, its type and size.",
      reactions: "Emoji reactions. The primary key (message, user, emoji) means one of each emoji per person per message.",
    },
    notes: [
      ["Unread counts without a table per message", "Count the messages in a conversation created after the member's last_read_at. One index on messages (conversation_id, created_at) makes that fast, and marking a chat as read is a single update."],
      ["Soft delete for messages", "deleted_at hides a message but keeps the row, so replies in its thread still make sense and the chat can show “This message was deleted”."],
      ["Composite primary keys", "conversation_members and reactions have no id column: the pair or triple of columns is the key. That makes duplicates impossible without an extra unique index."],
    ],
    code: `enum member_role (owner, admin, member)

users {
  id uuid pk default gen_random_uuid()
  username text not null unique
  display_name text not null
  avatar_url text
  created_at timestamptz not null default now()
}

conversations {
  id uuid pk default gen_random_uuid()
  is_group boolean not null default false
  name text
  created_by uuid > users.id on delete set null
  created_at timestamptz not null default now()
}

conversation_members {
  conversation_id uuid pk > conversations.id on delete cascade
  user_id uuid pk > users.id on delete cascade
  role member_role not null default member
  joined_at timestamptz not null default now()
  last_read_at timestamptz
  muted boolean not null default false
}

messages {
  id uuid pk default gen_random_uuid()
  conversation_id uuid not null > conversations.id on delete cascade
  sender_id uuid > users.id on delete set null
  parent_id uuid > messages.id on delete set null
  body text not null
  created_at timestamptz not null default now()
  edited_at timestamptz
  deleted_at timestamptz
  index (conversation_id, created_at)
}

attachments {
  id uuid pk default gen_random_uuid()
  message_id uuid not null > messages.id on delete cascade
  file_url text not null
  mime_type text not null
  size_bytes bigint not null
}

reactions {
  message_id uuid pk > messages.id on delete cascade
  user_id uuid pk > users.id on delete cascade
  emoji text pk
  created_at timestamptz not null default now()
}
`,
  },
  {
    slug: "blog",
    title: "Blog / CMS database schema",
    short: "Blog / CMS",
    description: "A database schema for a blog or simple CMS: authors, posts with drafts and publishing, categories, tags, comments with replies and media. ER diagram, explanations and PostgreSQL SQL.",
    intro: [
      "A blog is the classic first database, and it still teaches the important patterns: one-to-many (an author writes many posts), many-to-many (posts have many tags, tags have many posts) and self-references (a comment replying to a comment).",
      "Posts have a status and a published_at date, so drafts and scheduled posts live in the same table as published ones.",
    ],
    tables: {
      authors: "People who write. The bio and avatar appear on their posts.",
      posts: "The articles. slug is the URL (unique); status and published_at control drafts, scheduling and publishing.",
      categories: "One main section per post (News, Tutorials).",
      tags: "Free-form labels; a post can have many.",
      post_tags: "Joins posts and tags (many-to-many). Its primary key is the pair, so a tag can't be added twice.",
      comments: "Reader comments. parent_id makes a reply to another comment; approved supports moderation.",
      media: "Uploaded images and files, with alt text for accessibility.",
    },
    notes: [
      ["Many-to-many needs a table in between", "A post can't hold a list of tag ids in one column (well, it can, but you lose foreign keys and fast lookups). post_tags has one row per post–tag pair, and both directions are easy to query."],
      ["Scheduling for free", "Show posts where status = 'published' and published_at <= now(). A post with a future published_at goes live on its own."],
    ],
    code: `enum post_status (draft, published, archived)

authors {
  id uuid pk default gen_random_uuid()
  name text not null
  email text not null unique
  bio text
  avatar_url text
}

categories {
  id serial pk
  name text not null
  slug text not null unique
}

posts {
  id uuid pk default gen_random_uuid()
  author_id uuid not null > authors.id on delete restrict
  category_id int > categories.id on delete set null
  title text not null
  slug text not null unique
  excerpt text
  body text not null
  status post_status not null default draft
  published_at timestamptz
  updated_at timestamptz not null default now()
  index (status, published_at)
}

tags {
  id serial pk
  name text not null unique
}

post_tags {
  post_id uuid pk > posts.id on delete cascade
  tag_id int pk > tags.id on delete cascade
}

comments {
  id uuid pk default gen_random_uuid()
  post_id uuid not null > posts.id on delete cascade
  parent_id uuid > comments.id on delete cascade
  author_name text not null
  author_email text not null
  body text not null
  approved boolean not null default false
  created_at timestamptz not null default now()
  index (post_id, created_at)
}

media {
  id uuid pk default gen_random_uuid()
  uploaded_by uuid > authors.id on delete set null
  url text not null
  alt_text text
  mime_type text not null
  created_at timestamptz not null default now()
}
`,
  },
  {
    slug: "social-network",
    title: "Social network database schema",
    short: "Social network",
    description: "Database schema for a social media app: profiles, follows, posts, likes, comments, hashtags and notifications. ER diagram, design notes and PostgreSQL SQL.",
    intro: [
      "A social app is mostly relationships between people and between people and content: who follows whom, who liked what, who was mentioned. Each of those is a small table of pairs with a composite key, which keeps them cheap and duplicate-free.",
      "The feed itself isn't stored: it's a query over posts by the people you follow, served by an index on (author_id, created_at).",
    ],
    tables: {
      users: "Accounts and public profiles. username is unique and used in mentions and profile URLs.",
      follows: "Who follows whom. The pair is the primary key, so you can only follow someone once.",
      posts: "What people share. reply_to_id turns a post into a reply; visibility controls who can see it.",
      post_media: "Photos and videos on a post, in order.",
      likes: "A user liking a post, once (the pair is the key).",
      comments: "Comments under a post.",
      hashtags: "Each distinct hashtag, stored once.",
      post_hashtags: "Which hashtags appear in which posts, for hashtag pages and trends.",
      notifications: "Things to show a user (new follower, like, comment). read_at is empty until they see it.",
    },
    notes: [
      ["Counting likes and followers", "Counting rows (select count(*) from likes where post_id = …) is correct and fine for a start. When it gets slow, add a likes_count column to posts and update it in the same transaction."],
      ["The feed query", "Posts where author_id is in the people you follow, newest first. The index on posts (author_id, created_at) lets PostgreSQL read just the newest few per person."],
    ],
    code: `enum visibility (public, followers, private)
enum notification_kind (follow, like, comment, mention)

users {
  id uuid pk default gen_random_uuid()
  username text not null unique
  display_name text not null
  bio text
  avatar_url text
  created_at timestamptz not null default now()
}

follows {
  follower_id uuid pk > users.id on delete cascade
  followed_id uuid pk > users.id on delete cascade
  created_at timestamptz not null default now()
  index (followed_id)
}

posts {
  id uuid pk default gen_random_uuid()
  author_id uuid not null > users.id on delete cascade
  reply_to_id uuid > posts.id on delete set null
  body text not null
  visibility visibility not null default public
  created_at timestamptz not null default now()
  index (author_id, created_at)
}

post_media {
  id uuid pk default gen_random_uuid()
  post_id uuid not null > posts.id on delete cascade
  url text not null
  position smallint not null default 0
}

likes {
  user_id uuid pk > users.id on delete cascade
  post_id uuid pk > posts.id on delete cascade
  created_at timestamptz not null default now()
}

comments {
  id uuid pk default gen_random_uuid()
  post_id uuid not null > posts.id on delete cascade
  author_id uuid not null > users.id on delete cascade
  body text not null
  created_at timestamptz not null default now()
}

hashtags {
  id serial pk
  tag text not null unique
}

post_hashtags {
  post_id uuid pk > posts.id on delete cascade
  hashtag_id int pk > hashtags.id on delete cascade
}

notifications {
  id uuid pk default gen_random_uuid()
  user_id uuid not null > users.id on delete cascade
  actor_id uuid > users.id on delete cascade
  kind notification_kind not null
  post_id uuid > posts.id on delete cascade
  read_at timestamptz
  created_at timestamptz not null default now()
  index (user_id, created_at)
}
`,
  },
  {
    slug: "booking-system",
    title: "Booking system database schema",
    short: "Booking / reservations",
    description: "Database schema for an appointment or reservation booking system: businesses, services, staff, opening hours, bookings and payments. ER diagram, explanations and PostgreSQL SQL.",
    intro: [
      "Booking systems (hair salons, clinics, tennis courts, tutors) all come down to the same thing: a customer reserves a service with a resource for a time slot, and two bookings must never overlap.",
      "This schema keeps availability as weekly opening hours per staff member plus one-off time off, and stores each booking with a start and end time.",
    ],
    tables: {
      businesses: "The place taking bookings, with its time zone (essential: times are shown in local time).",
      services: "What can be booked, how long it takes and what it costs.",
      staff: "The people (or courts, rooms) that bookings are made with.",
      staff_services: "Which staff member offers which service.",
      working_hours: "Each staff member's regular weekly hours: day of week, start and end time.",
      time_off: "Holidays and one-off absences that override the weekly hours.",
      customers: "People who book.",
      bookings: "A reservation: customer, service, staff member, start and end, and its status.",
      booking_payments: "Deposits and payments for a booking.",
    },
    notes: [
      ["Stopping double bookings", "Store starts_at and ends_at as timestamptz. In PostgreSQL you can add an exclusion constraint so two active bookings for the same staff member can't overlap: EXCLUDE USING gist (staff_id WITH =, tstzrange(starts_at, ends_at) WITH &&). Add it in a migration after creating the tables."],
      ["Time zones", "Store moments as timestamptz (UTC inside) and keep the business's time zone. Opening hours are local times (time without date), so 09:00 stays 09:00 when the clocks change."],
    ],
    code: `enum booking_status (pending, confirmed, cancelled, completed, no_show)

businesses {
  id uuid pk default gen_random_uuid()
  name text not null
  timezone text not null default 'Europe/London'
  phone text
}

services {
  id uuid pk default gen_random_uuid()
  business_id uuid not null > businesses.id on delete cascade
  name text not null
  duration_minutes int not null
  price decimal(10,2) not null
  is_active boolean not null default true
}

staff {
  id uuid pk default gen_random_uuid()
  business_id uuid not null > businesses.id on delete cascade
  name text not null
  email text
}

staff_services {
  staff_id uuid pk > staff.id on delete cascade
  service_id uuid pk > services.id on delete cascade
}

working_hours {
  id serial pk
  staff_id uuid not null > staff.id on delete cascade
  weekday smallint not null
  starts time not null
  ends time not null
}

time_off {
  id serial pk
  staff_id uuid not null > staff.id on delete cascade
  starts_at timestamptz not null
  ends_at timestamptz not null
  reason text
}

customers {
  id uuid pk default gen_random_uuid()
  name text not null
  email text not null unique
  phone text
}

bookings {
  id uuid pk default gen_random_uuid()
  service_id uuid not null > services.id on delete restrict
  staff_id uuid not null > staff.id on delete restrict
  customer_id uuid not null > customers.id on delete restrict
  starts_at timestamptz not null
  ends_at timestamptz not null
  status booking_status not null default pending
  notes text
  created_at timestamptz not null default now()
  index (staff_id, starts_at)
}

booking_payments {
  id uuid pk default gen_random_uuid()
  booking_id uuid not null > bookings.id on delete cascade
  amount decimal(10,2) not null
  is_deposit boolean not null default false
  paid_at timestamptz not null default now()
}
`,
  },
  {
    slug: "saas-multi-tenant",
    title: "SaaS multi-tenant database schema",
    short: "SaaS with teams & billing",
    description: "Database schema for a multi-tenant SaaS app: organizations, members and roles, invitations, subscription plans, billing, API keys and an audit log. ER diagram and PostgreSQL SQL.",
    intro: [
      "Almost every B2B SaaS product has the same skeleton under its features: users belong to organizations (workspaces, teams), with a role in each; organizations subscribe to a plan; and every action is scoped to one organization.",
      "This is the shared-database, shared-schema model: every tenant's rows live in the same tables, each carrying organization_id. It's the simplest to run and works well with row-level security.",
    ],
    tables: {
      users: "People, independent of any organization (one login, many workspaces).",
      organizations: "The tenant: a company or team. slug is used in URLs.",
      memberships: "Who belongs to which organization, and their role there.",
      invitations: "Pending invites by email, with a token and an expiry date.",
      plans: "What you sell: name, price, limits.",
      subscriptions: "An organization's plan, its status and current billing period (mirrors Stripe or similar).",
      invoices: "Bills sent for a subscription.",
      projects: "An example of tenant data: everything the product stores carries organization_id.",
      api_keys: "Keys for an organization's integrations. Only a hash of the key is stored.",
      audit_log: "Who did what, when, in which organization. Useful for support and required by many customers.",
    },
    notes: [
      ["organization_id everywhere", "Every tenant-owned table has organization_id, and every query filters by it. In PostgreSQL, row-level security policies can enforce that, so a missing WHERE can't leak another customer's data."],
      ["Never store API keys in plain text", "Store a hash (like a password) plus a short prefix to show in the UI (“sk_live_ab12…”). If the database leaks, the keys are still useless."],
      ["Billing state", "Treat the payment provider as the source of truth and copy what you need (status, current period end) into subscriptions via webhooks."],
    ],
    code: `enum org_role (owner, admin, member, viewer)
enum subscription_status (trialing, active, past_due, canceled)

users {
  id uuid pk default gen_random_uuid()
  email text not null unique
  name text
  created_at timestamptz not null default now()
}

organizations {
  id uuid pk default gen_random_uuid()
  name text not null
  slug text not null unique
  created_at timestamptz not null default now()
}

memberships {
  organization_id uuid pk > organizations.id on delete cascade
  user_id uuid pk > users.id on delete cascade
  role org_role not null default member
  created_at timestamptz not null default now()
}

invitations {
  id uuid pk default gen_random_uuid()
  organization_id uuid not null > organizations.id on delete cascade
  email text not null
  role org_role not null default member
  token_hash text not null unique
  invited_by uuid > users.id on delete set null
  expires_at timestamptz not null
}

plans {
  id text pk
  name text not null
  monthly_price decimal(10,2) not null
  seat_limit int
}

subscriptions {
  id uuid pk default gen_random_uuid()
  organization_id uuid not null unique > organizations.id on delete cascade
  plan_id text not null > plans.id on delete restrict
  status subscription_status not null default trialing
  provider_subscription_id text unique
  current_period_end timestamptz
}

invoices {
  id uuid pk default gen_random_uuid()
  subscription_id uuid not null > subscriptions.id on delete cascade
  amount decimal(10,2) not null
  paid boolean not null default false
  issued_at timestamptz not null default now()
}

projects {
  id uuid pk default gen_random_uuid()
  organization_id uuid not null > organizations.id on delete cascade
  name text not null
  created_by uuid > users.id on delete set null
  created_at timestamptz not null default now()
  index (organization_id)
}

api_keys {
  id uuid pk default gen_random_uuid()
  organization_id uuid not null > organizations.id on delete cascade
  name text not null
  prefix text not null
  key_hash text not null unique
  last_used_at timestamptz
  revoked_at timestamptz
}

audit_log {
  id bigserial pk
  organization_id uuid not null > organizations.id on delete cascade
  actor_id uuid > users.id on delete set null
  action text not null
  target text
  details jsonb
  created_at timestamptz not null default now()
  index (organization_id, created_at)
}
`,
  },
  {
    slug: "project-management",
    title: "Project management database schema",
    short: "Tasks & projects",
    description: "Database schema for a project management or to-do app like Trello, Asana or Jira: workspaces, projects, boards, tasks, assignees, labels, comments and time tracking. ER diagram and PostgreSQL SQL.",
    intro: [
      "Task trackers share a shape: workspaces contain projects, projects contain tasks, and tasks move through statuses, get assigned to people, labelled, discussed and sometimes broken into subtasks.",
      "Task order within a column is stored as a number (position), so dragging a card only changes that one card's row.",
    ],
    tables: {
      users: "Everyone who can be assigned work.",
      workspaces: "A team or company space.",
      workspace_members: "Who is in a workspace, and as what.",
      projects: "A project (or board) inside a workspace.",
      statuses: "The columns of a board (To do, Doing, Done), per project and in order.",
      tasks: "The work. parent_id makes subtasks; position orders tasks within a status; due_date and priority for planning.",
      task_assignees: "Who is on a task (a task can have several people).",
      labels: "Coloured tags defined per project.",
      task_labels: "Which labels are on which task.",
      comments: "Discussion on a task.",
      time_entries: "Time logged on a task, by whom, in minutes.",
    },
    notes: [
      ["Ordering cards with a number", "position is a decimal. To drop a card between two others, give it the average of their positions; only that card changes. Renumber a column now and then if the numbers get too close."],
      ["Statuses as rows, not an enum", "Every team wants different columns. A statuses table per project lets them rename, add and reorder columns without a schema change."],
    ],
    code: `enum priority (low, medium, high, urgent)

users {
  id uuid pk default gen_random_uuid()
  email text not null unique
  name text not null
}

workspaces {
  id uuid pk default gen_random_uuid()
  name text not null
  created_at timestamptz not null default now()
}

workspace_members {
  workspace_id uuid pk > workspaces.id on delete cascade
  user_id uuid pk > users.id on delete cascade
  is_admin boolean not null default false
}

projects {
  id uuid pk default gen_random_uuid()
  workspace_id uuid not null > workspaces.id on delete cascade
  name text not null
  archived boolean not null default false
}

statuses {
  id uuid pk default gen_random_uuid()
  project_id uuid not null > projects.id on delete cascade
  name text not null
  position int not null
  is_done boolean not null default false
}

tasks {
  id uuid pk default gen_random_uuid()
  project_id uuid not null > projects.id on delete cascade
  status_id uuid > statuses.id on delete set null
  parent_id uuid > tasks.id on delete cascade
  title text not null
  description text
  priority priority not null default medium
  due_date date
  position decimal not null default 0
  created_by uuid > users.id on delete set null
  created_at timestamptz not null default now()
  index (project_id, status_id, position)
}

task_assignees {
  task_id uuid pk > tasks.id on delete cascade
  user_id uuid pk > users.id on delete cascade
}

labels {
  id uuid pk default gen_random_uuid()
  project_id uuid not null > projects.id on delete cascade
  name text not null
  color text not null default '#888888'
}

task_labels {
  task_id uuid pk > tasks.id on delete cascade
  label_id uuid pk > labels.id on delete cascade
}

comments {
  id uuid pk default gen_random_uuid()
  task_id uuid not null > tasks.id on delete cascade
  author_id uuid > users.id on delete set null
  body text not null
  created_at timestamptz not null default now()
}

time_entries {
  id uuid pk default gen_random_uuid()
  task_id uuid not null > tasks.id on delete cascade
  user_id uuid not null > users.id on delete cascade
  minutes int not null
  logged_on date not null default CURRENT_DATE
}
`,
  },
  {
    slug: "learning-platform",
    title: "Online learning platform (LMS) database schema",
    short: "Online courses (LMS)",
    description: "Database schema for an online course platform or LMS: courses, sections, lessons, enrollments, lesson progress, quizzes, answers and certificates. ER diagram and PostgreSQL SQL.",
    intro: [
      "An online course platform (like Udemy or a school's LMS) organizes content as courses → sections → lessons, and tracks each student's journey through them: enrollment, which lessons they've finished, quiz scores, a certificate at the end.",
      "Progress is stored per student per lesson, so “64% complete” is a simple count and resuming where you left off is one lookup.",
    ],
    tables: {
      users: "Students and instructors (role says which).",
      courses: "A course with its instructor, price and whether it's published.",
      sections: "Chapters of a course, in order.",
      lessons: "Videos, articles or quizzes inside a section, in order.",
      enrollments: "A student taking a course, when they joined and when they finished.",
      lesson_progress: "Which lessons a student has completed (and where they stopped in a video).",
      quiz_questions: "Questions for a quiz lesson.",
      quiz_options: "The possible answers to a question; is_correct marks the right ones.",
      quiz_attempts: "A student's attempt at a quiz and their score.",
      certificates: "Issued when a course is completed, with a public code to verify it.",
    },
    notes: [
      ["Course progress", "Completed lessons for the student in that course ÷ all lessons in the course. lesson_progress has one row per student per lesson, with the pair as its key."],
      ["Order with position", "Sections and lessons have a position, so instructors can reorder them without renaming anything."],
    ],
    code: `enum user_role (student, instructor, admin)
enum lesson_kind (video, article, quiz)

users {
  id uuid pk default gen_random_uuid()
  email text not null unique
  name text not null
  role user_role not null default student
}

courses {
  id uuid pk default gen_random_uuid()
  instructor_id uuid not null > users.id on delete restrict
  title text not null
  slug text not null unique
  description text
  price decimal(10,2) not null default 0
  published boolean not null default false
}

sections {
  id uuid pk default gen_random_uuid()
  course_id uuid not null > courses.id on delete cascade
  title text not null
  position int not null
}

lessons {
  id uuid pk default gen_random_uuid()
  section_id uuid not null > sections.id on delete cascade
  title text not null
  kind lesson_kind not null default video
  video_url text
  body text
  duration_seconds int
  position int not null
}

enrollments {
  user_id uuid pk > users.id on delete cascade
  course_id uuid pk > courses.id on delete cascade
  enrolled_at timestamptz not null default now()
  completed_at timestamptz
}

lesson_progress {
  user_id uuid pk > users.id on delete cascade
  lesson_id uuid pk > lessons.id on delete cascade
  completed boolean not null default false
  position_seconds int not null default 0
  updated_at timestamptz not null default now()
}

quiz_questions {
  id uuid pk default gen_random_uuid()
  lesson_id uuid not null > lessons.id on delete cascade
  prompt text not null
  position int not null
}

quiz_options {
  id uuid pk default gen_random_uuid()
  question_id uuid not null > quiz_questions.id on delete cascade
  label text not null
  is_correct boolean not null default false
}

quiz_attempts {
  id uuid pk default gen_random_uuid()
  user_id uuid not null > users.id on delete cascade
  lesson_id uuid not null > lessons.id on delete cascade
  score int not null
  submitted_at timestamptz not null default now()
}

certificates {
  id uuid pk default gen_random_uuid()
  user_id uuid not null > users.id on delete cascade
  course_id uuid not null > courses.id on delete cascade
  code text not null unique
  issued_at timestamptz not null default now()
  unique index (user_id, course_id)
}
`,
  },
  {
    slug: "inventory-management",
    title: "Inventory management database schema",
    short: "Inventory / warehouse",
    description: "Database schema for inventory and warehouse management: products, warehouses, stock levels, stock movements, suppliers and purchase orders. ER diagram, design notes and PostgreSQL SQL.",
    intro: [
      "Inventory systems answer “how many do we have, where, and why did it change?”. The key idea in this schema is that every change in stock is recorded as a movement (received, sold, moved, adjusted), and the current level is the sum of those movements.",
      "A stock_levels table keeps the current quantity per product per warehouse for fast reads, updated together with each movement.",
    ],
    tables: {
      products: "Items you stock, with SKU, unit and the level at which to reorder.",
      warehouses: "Places where stock is kept.",
      stock_levels: "Current quantity of each product in each warehouse (the pair is the key).",
      stock_movements: "Every change: how much (positive or negative), why, and what caused it. This is the history.",
      suppliers: "Who you buy from.",
      supplier_products: "Which supplier sells which product, at what cost and lead time.",
      purchase_orders: "Orders placed with a supplier, delivered to a warehouse.",
      purchase_order_items: "Lines of a purchase order: product, quantity ordered and received.",
    },
    notes: [
      ["A ledger of movements", "Never just overwrite a quantity. Insert a movement and update stock_levels in the same transaction; the movements explain every number and let you rebuild the levels if something goes wrong."],
      ["Reorder alerts", "Products where the total of stock_levels is below reorder_level. One index and one query."],
    ],
    code: `enum movement_reason (received, sold, returned, transferred, adjusted, damaged)
enum po_status (draft, ordered, partially_received, received, cancelled)

products {
  id uuid pk default gen_random_uuid()
  sku text not null unique
  name text not null
  unit text not null default 'pcs'
  reorder_level int not null default 0
  is_active boolean not null default true
}

warehouses {
  id uuid pk default gen_random_uuid()
  name text not null
  address text
}

stock_levels {
  product_id uuid pk > products.id on delete cascade
  warehouse_id uuid pk > warehouses.id on delete cascade
  quantity int not null default 0
  updated_at timestamptz not null default now()
}

stock_movements {
  id bigserial pk
  product_id uuid not null > products.id on delete restrict
  warehouse_id uuid not null > warehouses.id on delete restrict
  quantity int not null
  reason movement_reason not null
  reference text
  created_at timestamptz not null default now()
  index (product_id, created_at)
}

suppliers {
  id uuid pk default gen_random_uuid()
  name text not null
  email text
  phone text
}

supplier_products {
  supplier_id uuid pk > suppliers.id on delete cascade
  product_id uuid pk > products.id on delete cascade
  unit_cost decimal(10,2) not null
  lead_time_days int
}

purchase_orders {
  id uuid pk default gen_random_uuid()
  supplier_id uuid not null > suppliers.id on delete restrict
  warehouse_id uuid not null > warehouses.id on delete restrict
  status po_status not null default draft
  ordered_at timestamptz
  expected_at date
}

purchase_order_items {
  id uuid pk default gen_random_uuid()
  purchase_order_id uuid not null > purchase_orders.id on delete cascade
  product_id uuid not null > products.id on delete restrict
  quantity_ordered int not null
  quantity_received int not null default 0
  unit_cost decimal(10,2) not null
}
`,
  },
  {
    slug: "food-delivery",
    title: "Food delivery app database schema",
    short: "Food delivery",
    description: "Database schema for a food delivery or restaurant ordering app: restaurants, menus, menu item options, customers, orders, couriers and deliveries. ER diagram and PostgreSQL SQL.",
    intro: [
      "A food delivery app connects three kinds of people: customers who order, restaurants that cook, and couriers who deliver. This schema gives each its own table and ties them together through orders and deliveries.",
      "Menu options (size, extra cheese) are modelled as option groups and options, and the options chosen for each order line are copied with their price, just like order lines in a shop.",
    ],
    tables: {
      customers: "People who order, with a phone number for the courier.",
      customer_addresses: "Saved delivery addresses with coordinates for distance and courier routing.",
      restaurants: "Restaurants, their location and whether they're open now.",
      menu_categories: "Sections of a menu (Starters, Pizzas), in order.",
      menu_items: "Dishes with price and availability.",
      option_groups: "Choices for a dish (Size, Toppings), with how many can be picked.",
      options: "The choices themselves and their extra price.",
      orders: "An order from a customer to a restaurant, with status, totals and delivery address.",
      order_items: "Dishes in the order, with price copied at ordering time.",
      order_item_options: "Options chosen for each dish, with their price at the time.",
      couriers: "Delivery people and whether they're available.",
      deliveries: "Which courier delivers an order, with pickup and drop-off times.",
    },
    notes: [
      ["Options belong to the order line", "“Large, extra cheese” is stored per order line in order_item_options, copied from options with their price, so menu changes never alter past orders."],
      ["Status as an enum", "Orders go placed → accepted → preparing → ready → picked_up → delivered (or cancelled). An enum keeps typos out, and new steps can be added with ALTER TYPE … ADD VALUE."],
    ],
    code: `enum order_status (placed, accepted, preparing, ready, picked_up, delivered, cancelled)

customers {
  id uuid pk default gen_random_uuid()
  name text not null
  email text not null unique
  phone text not null
}

customer_addresses {
  id uuid pk default gen_random_uuid()
  customer_id uuid not null > customers.id on delete cascade
  label text
  address text not null
  lat decimal(9,6) not null
  lng decimal(9,6) not null
}

restaurants {
  id uuid pk default gen_random_uuid()
  name text not null
  address text not null
  lat decimal(9,6) not null
  lng decimal(9,6) not null
  is_open boolean not null default false
}

menu_categories {
  id uuid pk default gen_random_uuid()
  restaurant_id uuid not null > restaurants.id on delete cascade
  name text not null
  position int not null default 0
}

menu_items {
  id uuid pk default gen_random_uuid()
  category_id uuid not null > menu_categories.id on delete cascade
  name text not null
  description text
  price decimal(10,2) not null
  available boolean not null default true
}

option_groups {
  id uuid pk default gen_random_uuid()
  menu_item_id uuid not null > menu_items.id on delete cascade
  name text not null
  min_choices smallint not null default 0
  max_choices smallint not null default 1
}

options {
  id uuid pk default gen_random_uuid()
  group_id uuid not null > option_groups.id on delete cascade
  name text not null
  extra_price decimal(10,2) not null default 0
}

couriers {
  id uuid pk default gen_random_uuid()
  name text not null
  phone text not null
  is_available boolean not null default false
}

orders {
  id uuid pk default gen_random_uuid()
  customer_id uuid not null > customers.id on delete restrict
  restaurant_id uuid not null > restaurants.id on delete restrict
  address_id uuid > customer_addresses.id on delete set null
  status order_status not null default placed
  subtotal decimal(10,2) not null
  delivery_fee decimal(10,2) not null default 0
  placed_at timestamptz not null default now()
  index (restaurant_id, placed_at)
}

order_items {
  id uuid pk default gen_random_uuid()
  order_id uuid not null > orders.id on delete cascade
  menu_item_id uuid > menu_items.id on delete set null
  name text not null
  quantity int not null default 1
  unit_price decimal(10,2) not null
}

order_item_options {
  id uuid pk default gen_random_uuid()
  order_item_id uuid not null > order_items.id on delete cascade
  name text not null
  extra_price decimal(10,2) not null default 0
}

deliveries {
  id uuid pk default gen_random_uuid()
  order_id uuid not null unique > orders.id on delete cascade
  courier_id uuid > couriers.id on delete set null
  picked_up_at timestamptz
  delivered_at timestamptz
}
`,
  },
  {
    slug: "event-ticketing",
    title: "Event ticketing database schema",
    short: "Events & tickets",
    description: "Database schema for an event ticketing platform: venues, events, ticket types, orders, tickets with QR codes and check-ins. ER diagram, explanations and PostgreSQL SQL.",
    intro: [
      "Selling tickets means not selling more than you have. This schema gives every ticket type a capacity, and every sold ticket its own row with a unique code that's scanned at the door.",
      "Orders and tickets are separate: one order can hold several tickets for different people, each checked in on its own.",
    ],
    tables: {
      organizers: "People or companies running events.",
      venues: "Where events happen, with capacity.",
      events: "An event: when, where, and whether it's on sale.",
      ticket_types: "Kinds of ticket for an event (Early bird, VIP) with price and how many exist.",
      customers: "Ticket buyers.",
      orders: "A purchase: one customer, one payment, one or more tickets.",
      tickets: "One admission each: its type, the attendee's name and a unique code for the QR.",
      check_ins: "When and where a ticket was scanned. Unique per ticket, so a code can't get in twice.",
    },
    notes: [
      ["Not overselling", "Count tickets of a type before selling, inside a transaction that locks the ticket type row (SELECT … FOR UPDATE). Two buyers can't both get the last ticket."],
      ["Codes that can't be guessed", "tickets.code is unique and random (not the id), so nobody can forge the next ticket by changing a number."],
    ],
    code: `enum order_state (pending, paid, refunded, cancelled)

organizers {
  id uuid pk default gen_random_uuid()
  name text not null
  email text not null unique
}

venues {
  id uuid pk default gen_random_uuid()
  name text not null
  address text not null
  capacity int
}

events {
  id uuid pk default gen_random_uuid()
  organizer_id uuid not null > organizers.id on delete restrict
  venue_id uuid > venues.id on delete set null
  title text not null
  slug text not null unique
  starts_at timestamptz not null
  ends_at timestamptz
  on_sale boolean not null default false
}

ticket_types {
  id uuid pk default gen_random_uuid()
  event_id uuid not null > events.id on delete cascade
  name text not null
  price decimal(10,2) not null
  quantity int not null
  sales_end_at timestamptz
}

customers {
  id uuid pk default gen_random_uuid()
  email text not null unique
  name text not null
}

orders {
  id uuid pk default gen_random_uuid()
  customer_id uuid not null > customers.id on delete restrict
  state order_state not null default pending
  total decimal(10,2) not null
  created_at timestamptz not null default now()
}

tickets {
  id uuid pk default gen_random_uuid()
  order_id uuid not null > orders.id on delete cascade
  ticket_type_id uuid not null > ticket_types.id on delete restrict
  attendee_name text
  code text not null unique
  index (ticket_type_id)
}

check_ins {
  id uuid pk default gen_random_uuid()
  ticket_id uuid not null unique > tickets.id on delete cascade
  gate text
  scanned_at timestamptz not null default now()
}
`,
  },
  {
    slug: "crm",
    title: "CRM database schema",
    short: "CRM / sales pipeline",
    description: "Database schema for a CRM: companies, contacts, deals in a sales pipeline, pipeline stages, activities, notes and tasks. ER diagram, design notes and PostgreSQL SQL.",
    intro: [
      "A CRM keeps track of who you're talking to (companies and contacts), what you're trying to sell them (deals moving through pipeline stages) and everything that happened along the way (calls, emails, meetings, notes).",
      "Stages are rows rather than a fixed list, so each team can shape its own pipeline.",
    ],
    tables: {
      users: "Salespeople and team members who own records.",
      companies: "Organizations you deal with.",
      contacts: "People, usually at a company.",
      pipelines: "Sales pipelines (New business, Renewals).",
      stages: "Steps of a pipeline, in order, with a win probability.",
      deals: "An opportunity: value, stage, owner, expected close date.",
      deal_contacts: "Which contacts are involved in a deal.",
      activities: "Calls, emails and meetings, linked to a contact and/or a deal.",
      notes: "Free-text notes on a company, contact or deal.",
      tasks: "Follow-ups with a due date and an owner.",
    },
    notes: [
      ["Pipeline value", "Sum of deal value × stage probability for open deals gives a weighted forecast. Stages carry the probability so changing it updates every forecast."],
      ["Activities as the timeline", "Every touchpoint is a row with a kind and a time. A company's timeline is its contacts' and deals' activities, newest first."],
    ],
    code: `enum activity_kind (call, email, meeting, other)
enum deal_state (open, won, lost)

users {
  id uuid pk default gen_random_uuid()
  email text not null unique
  name text not null
}

companies {
  id uuid pk default gen_random_uuid()
  name text not null
  domain text unique
  industry text
  owner_id uuid > users.id on delete set null
}

contacts {
  id uuid pk default gen_random_uuid()
  company_id uuid > companies.id on delete set null
  first_name text not null
  last_name text
  email text unique
  phone text
  title text
  owner_id uuid > users.id on delete set null
}

pipelines {
  id uuid pk default gen_random_uuid()
  name text not null
}

stages {
  id uuid pk default gen_random_uuid()
  pipeline_id uuid not null > pipelines.id on delete cascade
  name text not null
  position int not null
  probability smallint not null default 0
}

deals {
  id uuid pk default gen_random_uuid()
  company_id uuid > companies.id on delete set null
  stage_id uuid not null > stages.id on delete restrict
  owner_id uuid > users.id on delete set null
  title text not null
  value decimal(12,2) not null default 0
  state deal_state not null default open
  expected_close date
  created_at timestamptz not null default now()
  index (stage_id)
}

deal_contacts {
  deal_id uuid pk > deals.id on delete cascade
  contact_id uuid pk > contacts.id on delete cascade
}

activities {
  id uuid pk default gen_random_uuid()
  kind activity_kind not null
  contact_id uuid > contacts.id on delete cascade
  deal_id uuid > deals.id on delete cascade
  user_id uuid > users.id on delete set null
  summary text not null
  happened_at timestamptz not null default now()
  index (contact_id, happened_at)
}

notes {
  id uuid pk default gen_random_uuid()
  company_id uuid > companies.id on delete cascade
  contact_id uuid > contacts.id on delete cascade
  deal_id uuid > deals.id on delete cascade
  author_id uuid > users.id on delete set null
  body text not null
  created_at timestamptz not null default now()
}

tasks {
  id uuid pk default gen_random_uuid()
  owner_id uuid not null > users.id on delete cascade
  deal_id uuid > deals.id on delete cascade
  contact_id uuid > contacts.id on delete cascade
  title text not null
  due_at timestamptz
  done boolean not null default false
}
`,
  },
];
