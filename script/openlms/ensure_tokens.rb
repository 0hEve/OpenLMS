# frozen_string_literal: true

# OpenLMS: make sure the two local identities exist and have their API tokens.
#
#   bin/rails runner script/openlms/ensure_tokens.rb
#
# - You, the student (OPENLMS_STUDENT_EMAIL, default student@openlms.local):
#   no admin roles, so Canvas shows the learner view. Every local browser
#   request runs as this user (single-user mode, lib/open_lms.rb). The desktop
#   app also keeps a desktop.token for it.
# - The AI Professor (OPENLMS_PROFESSOR_EMAIL, default professor@openlms.local):
#   account admin that authors courses and grades. Its professor.token is for
#   the local AI agent runtime calling http://127.0.0.1:3939/api/v1.
#
# Older installs had one admin login (OPENLMS_ADMIN_EMAIL, default
# you@openlms.local). That user becomes the student: it gets a student login,
# loses its admin roles, and its old login is retired. Its data is kept.
#
# Tokens are written to $OPENLMS_HOME/tokens/<name>.token (mode 0600). The
# plaintext token only exists at creation time, so if the file is lost a new
# token is issued and the old one is deleted.

home = ENV.fetch("OPENLMS_HOME")
token_dir = File.join(home, "tokens")
FileUtils.mkdir_p(token_dir, mode: 0o700)

student_email = OpenLms.student_email
professor_email = ENV.fetch("OPENLMS_PROFESSOR_EMAIL", "professor@openlms.local")
legacy_email = ENV.fetch("OPENLMS_ADMIN_EMAIL", "you@openlms.local")
root = Account.default
abort "[openlms] student and professor need different logins" if student_email.casecmp?(professor_email)

def admin_role(account)
  Role.get_built_in_role("AccountAdmin", root_account_id: account.id)
end

def add_login(user, email, account)
  password = SecureRandom.base64(24)
  pseudonym = user.pseudonyms.create!(unique_id: email, account:, password:, password_confirmation: password)
  unless user.communication_channels.email.by_path(email).exists?
    user.communication_channels.create!(path: email) { |cc| cc.workflow_state = "active" }
  end
  pseudonym
end

def find_login(account, email)
  account.pseudonyms.active.by_unique_id(email).first
end

# --- student ---------------------------------------------------------------
student_login = find_login(root, student_email)
legacy_login = find_login(Account.site_admin, legacy_email) || find_login(root, legacy_email)
legacy_login = nil if legacy_login == student_login
Pseudonym.transaction do
  unless student_login
    student = legacy_login&.user || User.create!(name: "Student")
    student.register! unless student.registered?
    student_login = add_login(student, student_email, root)
    puts "[openlms] #{legacy_login ? "moved #{legacy_email} to" : "created"} student #{student_email}"
  end
  # retire the old admin login once the student login exists (also on a rerun)
  if legacy_login && legacy_login.user_id == student_login.user_id
    legacy_login.destroy || raise("[openlms] could not retire #{legacy_email}")
  end
end
student = student_login.user

display_name = ENV["OPENLMS_USER_NAME"].presence
if display_name && student.name != display_name
  student.update!(name: display_name, short_name: display_name.split.first, sortable_name: nil)
end

# Pin the UI language to the Mac's language. Without this Canvas guesses from
# Accept-Language, and non-browser clients (Node's fetch sends "*") can make it
# pick the alphabetically first locale.
wanted = ENV["OPENLMS_LOCALE"].presence || "en"
locale = [wanted, wanted.tr("_", "-"), wanted.split(/[-_]/).first].find { |l| I18n.locale_available?(l) } || "en"
student.update!(locale:, browser_locale: locale) if student.locale != locale || student.browser_locale != locale
root.update!(default_locale: locale) if root.default_locale.blank?

<<<<<<< HEAD
# The student is a learner: no account admin roles anywhere.
student.account_users.active.find_each(&:destroy)

# --- AI professor ------------------------------------------------------------
professor_login = find_login(Account.site_admin, professor_email)
unless professor_login
  professor = User.create!(name: "AI Professor")
  professor.register!
  professor_login = add_login(professor, professor_email, Account.site_admin)
  puts "[openlms] created #{professor_email}"
end
professor = professor_login.user
abort "[openlms] student and professor resolved to the same user" if professor.id == student.id
# fresh setup creates the professor through Canvas's initial admin task, without a name
professor.update!(name: "AI Professor", short_name: "AI Professor", sortable_name: nil) if professor.name != "AI Professor"
[Account.site_admin, root].each do |account|
  membership = account.account_users.where(user: professor, role: admin_role(account)).first_or_initialize
  membership.workflow_state = "active"
  membership.save! if membership.changed?
end

# --- tokens ------------------------------------------------------------------
def ensure_token(user, name, purpose, token_dir, root_account: nil)
  path = File.join(token_dir, "#{name}.token")
  if File.exist?(path)
    plain = File.read(path).strip
    existing = AccessToken.authenticate(plain)
    if existing && existing.user_id == user.id && (root_account.nil? || existing.root_account_id == root_account.id)
      return plain
    end
  end

  user.access_tokens.where(purpose:).find_each(&:destroy)
  attrs = { purpose:, developer_key: DeveloperKey.default, workflow_state: "active" }
  attrs[:root_account] = root_account if root_account
  token = user.access_tokens.build(attrs)
  token.generate_token
  token.save!
  File.write(path, token.full_token)
  File.chmod(0o600, path)
  puts "[openlms] issued #{name} token for #{user.name}"
  token.full_token
end

ensure_token(student, "desktop", "OpenLMS Desktop", token_dir)
ensure_token(professor, "professor", "OpenLMS AI Professor", token_dir, root_account: root)
puts "[openlms] identities and tokens ready in #{token_dir}"
