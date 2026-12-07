# frozen_string_literal: true

describe OpenLms do
  describe ".single_user?" do
    it "is true when OPENLMS_SINGLE_USER is 1" do
      stub_const("ENV", ENV.to_h.merge("OPENLMS_SINGLE_USER" => "1"))
      expect(described_class.single_user?).to be(true)
    end

    it "is false when OPENLMS_SINGLE_USER is 0" do
      stub_const("ENV", ENV.to_h.merge("OPENLMS_SINGLE_USER" => "0"))
      expect(described_class.single_user?).to be(false)
    end

    it "is false when OPENLMS_SINGLE_USER is unset" do
      stub_const("ENV", ENV.to_h.except("OPENLMS_SINGLE_USER"))
      expect(described_class.single_user?).to be(false)
    end
  end

  describe ".local_request?" do
    def request_for(host, remote_addr, headers = {})
      ActionDispatch::Request.new(Rack::MockRequest.env_for("http://#{host}/", { "REMOTE_ADDR" => remote_addr }.merge(headers)))
    end

    it "accepts loopback hosts from a loopback address" do
      expect(described_class.local_request?(request_for("127.0.0.1:3939", "127.0.0.1"))).to be(true)
      expect(described_class.local_request?(request_for("localhost:3939", "127.0.0.1"))).to be(true)
    end

    it "rejects other host names, even from loopback" do
      expect(described_class.local_request?(request_for("rebound.example.com:3939", "127.0.0.1"))).to be(false)
    end

    it "rejects requests from other addresses" do
      expect(described_class.local_request?(request_for("localhost:3939", "10.0.0.5"))).to be(false)
    end

    it "rejects requests a browser marks as started by another site" do
      request = request_for("localhost:3939", "127.0.0.1", "HTTP_SEC_FETCH_SITE" => "cross-site")
      expect(described_class.local_request?(request)).to be(false)
    end
  end

  describe ".local_pseudonym" do
    before do
      stub_const("ENV", ENV.to_h.merge("OPENLMS_STUDENT_EMAIL" => "learner@example.com"))
    end

    it "finds the student's login" do
      user_with_pseudonym(active_all: true, username: "other@example.com")
      user_with_pseudonym(active_all: true, username: "learner@example.com")
      expect(described_class.local_pseudonym).to eql(@pseudonym)
    end

    it "is nil when the student's login is missing" do
      user_with_pseudonym(active_all: true, username: "other@example.com")
      expect(described_class.local_pseudonym).to be_nil
    end

    it "is nil when the student's login is suspended" do
      user_with_pseudonym(active_all: true, username: "learner@example.com")
      @pseudonym.update!(workflow_state: "suspended")
      expect(described_class.local_pseudonym).to be_nil
    end
  end
end
