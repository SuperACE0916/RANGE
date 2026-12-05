window.HELP_IMPROVE_VIDEOJS = false;

(function initPage() {
  function start() {
    var options = {
      slidesToScroll: 1,
      slidesToShow: 1,
      loop: true,
      infinite: true,
      autoplay: true,
      autoplaySpeed: 5000
    };

    if (window.bulmaCarousel && typeof bulmaCarousel.attach === 'function') {
      bulmaCarousel.attach('.carousel', options);
    }

    if (window.bulmaSlider && typeof bulmaSlider.attach === 'function') {
      bulmaSlider.attach();
    }

    var heroVideos = document.querySelectorAll('.hero-landing .hero-video-wrap video');
    if (!heroVideos.length) {
      return;
    }

    heroVideos.forEach(function(heroVideo) {
      var showVideo = function() {
        heroVideo.classList.add('is-ready');
      };

      if (heroVideo.readyState >= 2) {
        showVideo();
        return;
      }

      heroVideo.addEventListener('loadeddata', showVideo, { once: true });
      heroVideo.addEventListener('canplay', showVideo, { once: true });
      heroVideo.addEventListener('error', showVideo, { once: true });

      // Fallback to avoid staying fully blue when events are delayed/missed.
      setTimeout(showVideo, 1200);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
})();
