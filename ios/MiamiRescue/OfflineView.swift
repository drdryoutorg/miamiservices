import UIKit

/// What to show when the phone cannot reach the site at all. A web view's own failure page says
/// "Safari cannot open the page", which inside an app reads as though the app is broken rather
/// than the signal.
final class OfflineView: UIView {

    private let retry: () -> Void

    init(retry: @escaping () -> Void) {
        self.retry = retry
        super.init(frame: .zero)
        backgroundColor = Site.paper

        let title = UILabel()
        title.text = say("offline.title")
        title.font = .preferredFont(forTextStyle: .title2)
        title.adjustsFontForContentSizeCategory = true
        title.textColor = .label
        title.textAlignment = .center
        title.numberOfLines = 0

        let detail = UILabel()
        detail.text = say("offline.detail")
        detail.font = .preferredFont(forTextStyle: .body)
        detail.adjustsFontForContentSizeCategory = true
        detail.textColor = .secondaryLabel
        detail.textAlignment = .center
        detail.numberOfLines = 0

        var shape = UIButton.Configuration.filled()
        shape.title = say("offline.retry")
        shape.baseBackgroundColor = Site.flare
        shape.baseForegroundColor = .white
        shape.cornerStyle = .large
        shape.contentInsets = NSDirectionalEdgeInsets(top: 12, leading: 24, bottom: 12, trailing: 24)
        let button = UIButton(configuration: shape, primaryAction: UIAction { [weak self] _ in
            self?.retry()
        })

        let stack = UIStackView(arrangedSubviews: [title, detail, button])
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 10
        stack.setCustomSpacing(28, after: detail)
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)

        NSLayoutConstraint.activate([
            stack.centerYAnchor.constraint(equalTo: centerYAnchor),
            stack.leadingAnchor.constraint(equalTo: safeAreaLayoutGuide.leadingAnchor, constant: 32),
            stack.trailingAnchor.constraint(equalTo: safeAreaLayoutGuide.trailingAnchor, constant: -32),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("OfflineView is built in code, never from a storyboard")
    }
}
