# frozen_string_literal: true

#
# Copyright (C) 2026 - present Instructure, Inc.
#
# This file is part of Canvas.
#
# Canvas is free software: you can redistribute it and/or modify it under
# the terms of the GNU Affero General Public License as published by the Free
# Software Foundation, version 3 of the License.
#
# Canvas is distributed in the hope that it will be useful, but WITHOUT ANY
# WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR
# A PARTICULAR PURPOSE. See the GNU Affero General Public License for more
# details.
#
# You should have received a copy of the GNU Affero General Public License along
# with this program. If not, see <http://www.gnu.org/licenses/>.

describe FacultyResumeApiController do
  before { allow(OpenLms).to receive(:local_request?).and_return(true) }

  it "resumes the interrupted chats for the AI faculty" do
    user_session(site_admin_user)
    allow(OpenLms::Resumption).to receive(:resume_all).and_return(["office-hours"])
    post :create, format: :json
    expect(response.parsed_body).to eql({ "resumed" => ["office-hours"] })
  end

  it "is refused to the learner" do
    user_session(user_with_pseudonym(active_all: true))
    expect(OpenLms::Resumption).not_to receive(:resume_all)
    post :create, format: :json
    expect(response).to have_http_status(:forbidden)
  end
end
