# frozen_string_literal: true

describe "Professor chat routes", type: :routing do
  it "serves the Professor tab and its chat under the course" do
    expect(get: "/courses/7/professor").to route_to("professor_chat#show", course_id: "7")
    expect(get: "/courses/7/professor/chat").to route_to("professor_chat#state", course_id: "7", format: "json")
    %w[messages retry cancel threads].zip(%w[create retry cancel create_thread]).each do |path, action|
      expect(post: "/courses/7/professor/chat/#{path}").to route_to("professor_chat##{action}", course_id: "7", format: "json")
    end
  end
end
