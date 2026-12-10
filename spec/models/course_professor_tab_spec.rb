# frozen_string_literal: true

describe Course do
  describe "Professor tab" do
    before :once do
      course_with_student(active_all: true)
    end

    it "shows course members the tab once the course has a professor" do
      allow(OpenLms::ProfessorChat).to receive(:available?).with(@course.id).and_return(true)
      tab = @course.tabs_available(@student).find { |t| t[:id] == Course::TAB_PROFESSOR }
      expect(tab).to include(label: "Professor", href: :course_professor_path)
      expect(@course.tabs_available(@student).pluck(:id).first(2)).to eq([Course::TAB_HOME, Course::TAB_PROFESSOR])
    end

    it "shows in the course navigation as soon as the professor opens, despite the cached tabs" do
      available = false
      allow(OpenLms::ProfessorChat).to receive(:available?).with(@course.id) { available }
      tabs = -> { SectionTabHelper::AvailableSectionTabs.new(Course.find(@course.id), @student, Account.default, {}).to_a.pluck(:id) }
      enable_cache do
        expect(tabs.call).not_to include(Course::TAB_PROFESSOR)
        available = true
        expect(tabs.call).to include(Course::TAB_PROFESSOR)
      end
    end

    it "has no tab without a professor" do
      allow(OpenLms::ProfessorChat).to receive(:available?).with(@course.id).and_return(false)
      expect(@course.tabs_available(@student).pluck(:id)).not_to include(Course::TAB_PROFESSOR)
    end
  end
end
